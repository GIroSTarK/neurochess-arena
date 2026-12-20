import type { NeurochessClient } from "@neurochess/client";
import type { GameDetails } from "@neurochess/contracts";

import { ApiFailure } from "./failures";
import type { PublicIdentity } from "./identity";

export async function discoverUnfinishedGame(
  client: NeurochessClient,
  intent: PublicIdentity["intent"],
  signal: AbortSignal,
): Promise<GameDetails | null> {
  try {
    return await client.games.unfinished(signal);
  } catch (error) {
    // A first guest visit has no session yet. Only an explicit game action may create one.
    if (intent === "guest" && error instanceof ApiFailure && error.code === "UNAUTHORIZED") {
      return null;
    }
    throw error;
  }
}
