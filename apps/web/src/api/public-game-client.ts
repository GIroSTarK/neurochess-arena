import { createPublicGameApi } from "@neurochess/client/compat";
import type { GameDetails } from "@neurochess/contracts";

import { ApiFailure } from "./failures";
import type { PublicIdentity } from "./identity";
export { createPublicGameApi, type PublicGameApi } from "@neurochess/client/compat";

export async function discoverUnfinishedGame(
  apiBaseUrl: string,
  identity: PublicIdentity,
  signal: AbortSignal,
): Promise<GameDetails | null> {
  try {
    return await createPublicGameApi(apiBaseUrl, { identity }).unfinished(signal);
  } catch (error) {
    // A first guest visit has no session yet. Only an explicit game action may create one.
    if (
      identity.intent === "guest" &&
      error instanceof ApiFailure &&
      error.code === "UNAUTHORIZED"
    ) {
      return null;
    }
    throw error;
  }
}
