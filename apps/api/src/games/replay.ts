import { createGame } from "@neurochess/chess";
import type { GamePgnResponse, GameReplayResponse, GameSnapshot } from "@neurochess/contracts";

import type { Principal } from "../identity/principal.js";

import { GameRequestError } from "./errors.js";

export function createReplayReader(
  readSnapshot: (principal: Principal, gameId: string) => Promise<GameSnapshot>,
) {
  async function terminalSnapshot(principal: Principal, gameId: string) {
    const snapshot = await readSnapshot(principal, gameId);

    if (snapshot.state !== "completed" && snapshot.state !== "aborted") {
      throw new GameRequestError("INVALID_GAME_STATE");
    }

    return snapshot;
  }

  return {
    async replay(principal: Principal, gameId: string): Promise<GameReplayResponse> {
      return {
        snapshot: await terminalSnapshot(principal, gameId),
        initialFen: createGame().snapshot().fen,
      };
    },
    async pgn(principal: Principal, gameId: string): Promise<GamePgnResponse> {
      const snapshot = await terminalSnapshot(principal, gameId);

      return { gameId: snapshot.gameId, version: snapshot.version, pgn: snapshot.pgn };
    },
  };
}
