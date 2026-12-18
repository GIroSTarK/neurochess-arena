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

export async function prepareGameCommand(
  tx: CommandPreparationTransaction,
  principal: Principal,
  identity: GameCommandIdentity,
  options: CommandPreparationOptions,
) {
  const authorized = await lockGameCommand(tx, principal, identity, options);
  return { ...(await restorePosition(tx, authorized)), stored: authorized.stored };
}
