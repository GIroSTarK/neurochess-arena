import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { ChessGame } from "@neurochess/chess";
import type {
  AiControlledTurnCommand,
  AiProvider,
  ChessColor,
  GameCommandIdentity,
} from "@neurochess/contracts";
import type { AiExecutionTransaction, StoredAiTurnReservation } from "@neurochess/database";

import type { Principal } from "../identity/principal.js";
import type { AiProviderAdapter } from "../providers/adapter.js";

import { MAX_INVALID_OUTPUTS_PER_TURN } from "./ai-outcome-policy.js";
import { authorizeGameControl } from "./authorization.js";
import type { CommandPreparationTransaction } from "./command-preparation.js";
import { requireController } from "./controller-presence.js";
import { AiTurnError, GameConflictError, GameIntegrityError, GameRequestError } from "./errors.js";
import { type AuthorizedGame, restorePosition } from "./restoration.js";

export type AiAdapters = Readonly<Partial<Record<AiProvider, AiProviderAdapter>>>;
export type LockAiCommand = (
  tx: CommandPreparationTransaction,
  principal: Principal,
  command: GameCommandIdentity,
) => Promise<AuthorizedGame>;

type AiExecutionRecheckTransaction = CommandPreparationTransaction &
  Pick<AiExecutionTransaction, "getAiController" | "getAiTurnReservation">;

function requireAiSeat(
  principal: Principal,
  { stored, configuration, participants }: AuthorizedGame,
  color: ChessColor,
  step = false,
) {
  authorizeGameControl(principal, stored);
  if (stored.state !== (step ? "paused" : "active")) {
    throw new GameRequestError("INVALID_GAME_STATE");
  }
  const seat = configuration?.seats[color];
  const participant = participants.find((entry) => entry.color === color);
  if (stored.isSandbox || seat?.type !== "ai" || participant?.seatType !== "ai") {
    throw new GameRequestError("FORBIDDEN");
  }
  return { seat, participantId: participant.id, color };
}

function prepareExecutionGame(restoredGame: ChessGame, step = false): ChessGame {
  // A paused step resumes only this in-memory aggregate, never the persisted snapshot.
  if (step && !restoredGame.resume().ok) throw new GameIntegrityError();
  return restoredGame;
}

export function requireNoAiReservation(pending: StoredAiTurnReservation | undefined) {
  if (pending) {
    throw new AiTurnError(
      pending.state === "in_flight" ? "AI_TURN_IN_PROGRESS" : "AI_TURN_RECOVERY_REQUIRED",
    );
  }
}

export async function reserveAiExecution(
  tx: AiExecutionRecheckTransaction &
    Pick<AiExecutionTransaction, "reserveAiTurn" | "getOrCreateAiTurn">,
  principal: Principal,
  command: AiControlledTurnCommand,
  options: {
    readonly lockCommand: LockAiCommand;
    readonly adapters: AiAdapters;
    readonly signal: AbortSignal;
  },
) {
  const authorized = await options.lockCommand(tx, principal, command);
  const restored = await restorePosition(tx, authorized);
  const { snapshot: persistedSnapshot } = restored;
  const selected = requireAiSeat(principal, authorized, persistedSnapshot.turn, command.step);
  const executionGame = prepareExecutionGame(restored.game, command.step);
  await requireController(tx, command.gameId, command.controllerId);
  requireNoAiReservation(await tx.getAiTurnReservation(command.gameId));
  const adapter = options.adapters[selected.seat.provider];
  if (adapter?.provider !== selected.seat.provider) {
    throw new AiTurnError("AI_ADAPTER_UNAVAILABLE");
  }
  if (options.signal.aborted) throw new AiTurnError("AI_TURN_CANCELLED");
  const reservationId = randomUUID();
  await tx.reserveAiTurn({
    gameId: command.gameId,
    commandId: command.commandId,
    expectedVersion: command.expectedVersion,
    reservationId,
  });
  const turn = await tx.getOrCreateAiTurn({
    gameId: command.gameId,
    ply: persistedSnapshot.moves.length + 1,
    color: selected.color,
  });
  if (
    turn.invalidOutputCount >= MAX_INVALID_OUTPUTS_PER_TURN ||
    turn.acceptedMovePly !== null ||
    turn.color !== selected.color
  ) {
    throw new GameIntegrityError();
  }
  const invocation = {
    turnId: turn.id,
    reservationId,
    commandId: command.commandId,
    expectedVersion: command.expectedVersion,
    provider: selected.seat.provider,
    modelId: selected.seat.modelId,
  };
  const executionSnapshot = executionGame.snapshot();
  return {
    selected,
    configuration: authorized.configuration,
    adapter,
    reservationId,
    invocation,
    context: {
      fen: executionSnapshot.fen,
      pgn: executionSnapshot.pgn,
      color: executionSnapshot.turn,
      turn: executionSnapshot.turn,
      legalMoves: [...executionSnapshot.legalMoves],
    },
  };
}

export type ReservedAiExecution = Awaited<ReturnType<typeof reserveAiExecution>>;

export async function recheckAiExecution(
  tx: AiExecutionRecheckTransaction,
  principal: Principal,
  command: AiControlledTurnCommand,
  reserved: ReservedAiExecution,
  lockCommand: LockAiCommand,
) {
  const authorized = await lockCommand(tx, principal, command);
  const { stored } = authorized;
  const selected = requireAiSeat(principal, authorized, reserved.selected.color, command.step);
  // Only the engine at reservation determines the turn. These projections fence that context.
  if (
    stored.fen !== reserved.context.fen ||
    stored.pgn !== reserved.context.pgn ||
    stored.result !== "*" ||
    stored.terminationReason !== null
  ) {
    throw new GameIntegrityError();
  }
  const leaseExpiry = await requireController(tx, command.gameId, command.controllerId);
  const pending = await tx.getAiTurnReservation(command.gameId);
  if (
    pending?.reservationId !== reserved.reservationId ||
    pending.state !== "in_flight" ||
    pending.commandId !== command.commandId ||
    pending.expectedVersion !== command.expectedVersion ||
    selected.participantId !== reserved.selected.participantId ||
    !isDeepStrictEqual(authorized.configuration, reserved.configuration)
  ) {
    throw new GameConflictError((await restorePosition(tx, authorized)).snapshot);
  }
  return { authorized, leaseExpiry };
}

export async function restoreAiExecution(
  tx: Pick<CommandPreparationTransaction, "getMoves">,
  { authorized, leaseExpiry }: Awaited<ReturnType<typeof recheckAiExecution>>,
  step = false,
) {
  const { game, snapshot } = await restorePosition(tx, authorized);
  return {
    stored: authorized.stored,
    persistedSnapshot: snapshot,
    executionGame: prepareExecutionGame(game, step),
    leaseExpiry,
  };
}

export type RecheckedAiExecution = Awaited<ReturnType<typeof restoreAiExecution>>;
