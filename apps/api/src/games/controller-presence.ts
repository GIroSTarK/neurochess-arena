import { profileUsernameSchema } from "@neurochess/contracts";
import type { AiExecutionTransaction, AiWriteLease } from "@neurochess/database";

import type { Principal } from "../identity/principal.js";

import { AiTurnError, GameRequestError } from "./errors.js";
import type { AiWriteAuthority } from "./transactions.js";

export const CONTROLLER_LEASE_MS = 15_000;

export async function requireController(
  tx: Pick<AiExecutionTransaction, "getAiController">,
  gameId: string,
  controllerId?: string,
) {
  const lease = await tx.getAiController(gameId);

  if (!controllerId || lease?.controllerId !== controllerId.toLowerCase() || lease.expired) {
    throw new AiTurnError("AI_CONTROLLER_LOST");
  }

  return lease.expiresAt;
}

export async function requireAiWriteAuthority(
  tx: AiWriteAuthority,
  principal: Principal,
  lease: AiWriteLease,
) {
  const authority = await tx.getAiWriteAuthority(principal, lease);
  if (!authority) throw new GameRequestError("UNAUTHORIZED");

  if (
    principal.kind === "account" &&
    !profileUsernameSchema.safeParse(authority.username).success
  ) {
    throw new GameRequestError("PROFILE_REQUIRED");
  }

  if (!authority.controllerValid) throw new AiTurnError("AI_CONTROLLER_LOST");
}
