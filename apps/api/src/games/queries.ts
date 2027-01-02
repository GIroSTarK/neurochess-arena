import {
  type GameSnapshot,
  type GameView,
  isAiGameMode,
  type UnfinishedGameDetails,
} from "@neurochess/contracts";
import type { RunGameTransaction } from "@neurochess/database";

import type { Principal } from "../identity/principal.js";
import { requireActivePrincipal } from "../identity/validity.js";

import { gameCapabilities } from "./capabilities.js";
import { GameIntegrityError, GameRequestError } from "./errors.js";
import { restoreAuthorizedGame } from "./restoration.js";
import type { GameQueryReader } from "./transactions.js";

function requireUnfinished(
  snapshot: GameSnapshot,
): asserts snapshot is NonNullable<UnfinishedGameDetails["game"]>["snapshot"] {
  if (snapshot.state !== "active" && snapshot.state !== "paused") throw new GameIntegrityError();
}

export function createGameQueries(repository: { read: RunGameTransaction<GameQueryReader> }) {
  async function restore(reader: GameQueryReader, principal: Principal, gameId: string) {
    await requireActivePrincipal(reader, principal);
    const stored = await reader.getGame(gameId);
    if (!stored) throw new GameRequestError("NOT_FOUND");
    const restored = await restoreAuthorizedGame(reader, principal, stored);

    return { stored, restored };
  }

  function readDetails(principal: Principal, gameId: string): Promise<GameView> {
    return repository.read(async (reader) => {
      const { stored, restored } = await restore(reader, principal, gameId);
      const { snapshot, configuration } = restored;
      const pending =
        isAiGameMode(stored.mode) && (snapshot.state === "active" || snapshot.state === "paused")
          ? await reader.getAiTurnReservation(stored.id)
          : undefined;

      return {
        snapshot,
        configuration,
        capabilities: gameCapabilities(principal, stored, restored, pending?.state),
      };
    });
  }

  function readSnapshot(principal: Principal, gameId: string): Promise<GameSnapshot> {
    return repository.read(async (reader) => {
      const { restored } = await restore(reader, principal, gameId);

      return restored.snapshot;
    });
  }

  return {
    details: readDetails,
    snapshot: readSnapshot,
    unfinishedGame(principal: Principal): Promise<UnfinishedGameDetails> {
      return repository.read(async (reader) => {
        await requireActivePrincipal(reader, principal);
        const stored =
          principal.kind === "account"
            ? await reader.findUnfinishedAccountGame(principal.userId)
            : await reader.findUnfinishedGame(principal.guestSessionId);
        if (!stored) return { game: null };
        const { snapshot, configuration } = await restoreAuthorizedGame(reader, principal, stored);
        requireUnfinished(snapshot);

        return { game: { snapshot, configuration } };
      });
    },
  };
}
