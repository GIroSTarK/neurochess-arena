import type { GameCommandIdentity } from "@neurochess/contracts";
import type {
  GameStateTransaction,
  IdentityTransaction,
  RoomTransaction,
} from "@neurochess/database";

import type { Principal } from "../identity/principal.js";
import { lockPrincipal, requireActivePrincipal } from "../identity/validity.js";

import { GameConflictError, GameRequestError } from "./errors.js";
import {
  type AuthorizedGame,
  type GameRestorationReader,
  readAuthorizedGame,
  restorePosition,
} from "./restoration.js";

export type CommandPreparationTransaction = IdentityTransaction &
  GameRestorationReader &
  Pick<GameStateTransaction, "getGame" | "lockGame" | "hasCommand"> &
  Pick<RoomTransaction, "lockSharedRooms">;

export interface CommandPreparationOptions {
  readonly sandboxEnabled: boolean;
  readonly allowRoomCommands: boolean;
}

export async function lockGameCommand(
  tx: CommandPreparationTransaction,
  principal: Principal,
  identity: GameCommandIdentity,
  options: CommandPreparationOptions,
): Promise<AuthorizedGame> {
  if ((await tx.getGame(identity.gameId))?.mode === "human_vs_human") await tx.lockSharedRooms();
  if (!(await lockPrincipal(tx, principal))) {
    throw new GameRequestError("UNAUTHORIZED");
  }
  const stored = await tx.lockGame(identity.gameId);
  await requireActivePrincipal(tx, principal);
  if (!stored) throw new GameRequestError("NOT_FOUND");
  const authorized = await readAuthorizedGame(tx, principal, stored, options.sandboxEnabled);
  if (stored.mode === "human_vs_human" && !options.allowRoomCommands) {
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

export async function prepareGameCommand(
  tx: CommandPreparationTransaction,
  principal: Principal,
  identity: GameCommandIdentity,
  options: CommandPreparationOptions,
) {
  const authorized = await lockGameCommand(tx, principal, identity, options);
  return { ...(await restorePosition(tx, authorized)), stored: authorized.stored };
}
