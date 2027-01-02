import {
  type GameCommandIdentity,
  isAiGameMode,
  type LifecycleCommand,
  type MoveCommand,
} from "@neurochess/contracts";
import type { StoredAiTurnReservation } from "@neurochess/database";

import type { Principal } from "../identity/principal.js";
import { lockPrincipal, requireActivePrincipal } from "../identity/validity.js";

import { AiTurnError, GameConflictError, GameRequestError } from "./errors.js";
import { type AuthorizedGame, readAuthorizedGame, restorePosition } from "./restoration.js";
import type { CommandLockTransaction, HumanCommandTransaction } from "./transactions.js";

export async function lockGameCommand(
  tx: CommandLockTransaction,
  principal: Principal,
  identity: GameCommandIdentity,
  scope: "room" | "solo",
): Promise<AuthorizedGame> {
  const lockRoom = scope === "room";
  if (lockRoom) await tx.lockSharedRooms();

  if (!(await lockPrincipal(tx, principal))) {
    throw new GameRequestError("UNAUTHORIZED");
  }

  const stored = await tx.lockGame(identity.gameId);
  await requireActivePrincipal(tx, principal);
  if (!stored) throw new GameRequestError("NOT_FOUND");
  const authorized = await readAuthorizedGame(tx, principal, stored);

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
  tx: HumanCommandTransaction,
  principal: Principal,
  command: MoveCommand | LifecycleCommand,
) {
  const mode = await tx.getGameMode(command.gameId);
  const authorized = await lockGameCommand(
    tx,
    principal,
    command,
    mode === "human_vs_human" ? "room" : "solo",
  );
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
