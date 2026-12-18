import { profileUsernameSchema } from "@neurochess/contracts";
import type { IdentityReader, IdentityTransaction } from "@neurochess/database";

import { GameRequestError } from "../games/errors.js";

import { type GameIdentity, isGuestPrincipal, type Principal } from "./principal.js";

async function activePrincipal(
  reader: Pick<IdentityReader, "getGuest" | "hasAccountSession">,
  principal: Principal,
): Promise<boolean> {
  switch (principal.kind) {
    case "guest":
      return Boolean(await reader.getGuest(principal.guestSessionId));
    case "account":
      return (
        Boolean(principal.userId && principal.sessionId) &&
        (await reader.hasAccountSession(principal.userId, principal.sessionId))
      );
    default:
      return false;
  }
}

export async function requireActivePrincipal(
  reader: IdentityReader,
  principal: Principal,
): Promise<void> {
  if (!(await activePrincipal(reader, principal))) {
    throw new GameRequestError("UNAUTHORIZED");
  }
  await requireGameProfile(reader, principal);
}

async function requireGameProfile(
  reader: Pick<IdentityReader, "getAccountUsername">,
  principal: Principal,
) {
  if (
    principal.kind === "account" &&
    !profileUsernameSchema.safeParse(await reader.getAccountUsername(principal.userId)).success
  ) {
    throw new GameRequestError("PROFILE_REQUIRED");
  }
}

// Lock identity before game, even for expired-session cleanup. Callers accepting user
// commands must require true; the repository rechecks validity after the lock wait.
export async function lockPrincipal(
  tx: IdentityTransaction,
  principal: Principal,
): Promise<boolean> {
  if (principal.kind === "guest") return Boolean(await tx.lockGuest(principal.guestSessionId));
  await lockIdentity(tx, principal);
  if (!(await activePrincipal(tx, principal))) return false;
  await requireGameProfile(tx, principal);
  return true;
}

export async function lockIdentity(
  tx: Pick<IdentityTransaction, "lockGuest" | "lockAccount">,
  identity: GameIdentity,
): Promise<void> {
  if (isGuestPrincipal(identity)) await tx.lockGuest(identity.guestSessionId);
  else if (identity.userId) await tx.lockAccount(identity.userId);
}
