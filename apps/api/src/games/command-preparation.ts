import {
  type GameCommandIdentity,
  isAiGameMode,
  type LifecycleCommand,
  type MoveCommand,
} from "@neurochess/contracts";
import type {
  AiExecutionReader,
  GameStateTransaction,
  IdentityTransaction,
  RoomTransaction,
  StoredAiTurnReservation,
} from "@neurochess/database";

import type { Principal } from "../identity/principal.js";
import { lockPrincipal, requireActivePrincipal } from "../identity/validity.js";

import { AiTurnError, GameConflictError, GameRequestError } from "./errors.js";
import {
  type AuthorizedGame,
  type GameRestorationReader,
  readAuthorizedGame,
  restorePosition,
} from "./restoration.js";

export type CommandPreparationTransaction = IdentityTransaction &
  GameRestorationReader &
  Pick<GameStateTransaction, "getGameRouting" | "lockGame" | "hasCommand"> &
  Pick<RoomTransaction, "lockSharedRooms">;

export type CommandScope = "room" | "solo";

export interface CommandPreparationOptions {
  readonly sandboxEnabled: boolean;
  readonly scope: CommandScope | undefined;
}

export async function lockGameCommand(
  tx: CommandPreparationTransaction,
  principal: Principal,
  identity: GameCommandIdentity,
  options: CommandPreparationOptions,
): Promise<AuthorizedGame> {
  const lockRoom =
    options.scope === undefined
      ? (await tx.getGameRouting(identity.gameId))?.mode === "human_vs_human"
      : options.scope === "room";
  if (lockRoom) await tx.lockSharedRooms();
  if (!(await lockPrincipal(tx, principal))) {
    throw new GameRequestError("UNAUTHORIZED");
  }
  const stored = await tx.lockGame(identity.gameId);
  await requireActivePrincipal(tx, principal);
  if (!stored) throw new GameRequestError("NOT_FOUND");
  const authorized = await readAuthorizedGame(tx, principal, stored, options.sandboxEnabled);
  // Routing can select a lock protocol, never authorize an ungated room write.
  if (stored.mode === "human_vs_human" && !lockRoom) {
    throw new GameRequestError("FORBIDDEN");
  }
  // Accepted IDs span every command kind, including retries after completion.
  if (
    identity.expectedVersion !== stored.version ||
    (await tx.hasCommand(stored.id, identity.commandId.toLowerCase()))
  ) {
    throw new GameConflictError((await restorePosition(tx, authorized)).snapshot);
  }
  return authorized;
}

export function requireNoAiReservation(pending: StoredAiTurnReservation | undefined) {
  if (pending) {
    throw new AiTurnError(
      pending.state === "in_flight" ? "AI_TURN_IN_PROGRESS" : "AI_TURN_RECOVERY_REQUIRED",
    );
  }
}

export async function prepareGameCommand(
  tx: CommandPreparationTransaction & Pick<AiExecutionReader, "getAiTurnReservation">,
  principal: Principal,
  command: MoveCommand | LifecycleCommand,
  options: CommandPreparationOptions,
) {
  const authorized = await lockGameCommand(tx, principal, command, options);
  const restored = await restorePosition(tx, authorized);
  const { stored } = authorized;
  const commandId = command.commandId.toLowerCase();
  const pending = isAiGameMode(stored.mode) ? await tx.getAiTurnReservation(stored.id) : undefined;
  // Resume must report a pending step even if it reuses that step's command ID.
  if ("action" in command && command.action === "resume") requireNoAiReservation(pending);
  if (pending?.commandId === commandId) throw new GameConflictError(restored.snapshot);
  return { ...restored, stored, commandId, hasReservation: pending !== undefined };
}

export type PreparedGameCommand = Awaited<ReturnType<typeof prepareGameCommand>>;
