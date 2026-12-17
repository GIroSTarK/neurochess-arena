import {
  gameDeleteRequestSchema,
  type GameDetails,
  gameDetailsSchema,
  gameHistoryClearRequestSchema,
  type GameHistoryDeletedResponse,
  gameHistoryDeletedResponseSchema,
  type GameHistoryQuery,
  gameHistoryQuerySchema,
  type GameHistoryResponse,
  gameHistoryResponseSchema,
  type GameView,
  gameViewMediaType,
  gameViewSchema,
  unfinishedGameDetailsSchema,
} from "@neurochess/contracts";

import { ApiFailure } from "./errors.js";
import type { createGameRequest } from "./game-request.js";
import { detailsFor, gamePath, inputForGame } from "./game-validation.js";

export interface PublicGameApi {
  details(
    this: void,
    gameId: string,
    signal: AbortSignal,
    projection?: "capabilities",
  ): Promise<GameView>;
  unfinished(this: void, signal: AbortSignal): Promise<GameDetails | null>;
  history(this: void, query: GameHistoryQuery, signal: AbortSignal): Promise<GameHistoryResponse>;
  deleteGame(this: void, gameId: string, signal: AbortSignal): Promise<GameHistoryDeletedResponse>;
  clearHistory(this: void, signal: AbortSignal): Promise<GameHistoryDeletedResponse>;
}

export function createHistory(
  request: ReturnType<typeof createGameRequest>,
  account: boolean,
): PublicGameApi {
  return {
    async details(gameId, signal, projection) {
      return detailsFor(
        await request(
          gamePath(gameId) + "/details",
          projection ? gameViewSchema : gameDetailsSchema,
          signal,
          undefined,
          {
            errorContext: gameId,
            ...(projection ? { accept: `${gameViewMediaType}, application/json;q=0.9` } : {}),
          },
        ),
        gameId.toLowerCase(),
      );
    },
    async unfinished(signal) {
      const { game } = await request("/games/unfinished", unfinishedGameDetailsSchema, signal);
      return game ? detailsFor(game) : null;
    },
    async history(query, signal) {
      if (!account) throw new ApiFailure("local", "UNAUTHORIZED");
      const input = inputForGame(gameHistoryQuerySchema, query);
      const search = new URLSearchParams({
        limit: String(input.limit),
        ...(input.cursor ? { cursor: input.cursor } : {}),
      });
      const page = await request(
        "/games/history?" + search.toString(),
        gameHistoryResponseSchema,
        signal,
      );
      let boundary = input.cursor;
      const ids = new Set<string>();
      if (page.games.length > input.limit) throw new ApiFailure("malformed");
      for (const game of page.games) {
        const key = game.finishedAt + "_" + game.gameId;
        if (ids.has(game.gameId) || (boundary && key >= boundary)) {
          throw new ApiFailure("malformed");
        }
        boundary = key;
        ids.add(game.gameId);
      }
      if (page.nextCursor && (!page.games.length || page.nextCursor !== boundary)) {
        throw new ApiFailure("malformed");
      }
      return page;
    },
    async deleteGame(gameId, signal) {
      if (!account) throw new ApiFailure("local", "UNAUTHORIZED");
      return request(
        gamePath(gameId) + "/delete",
        gameHistoryDeletedResponseSchema,
        signal,
        inputForGame(gameDeleteRequestSchema, { gameId, confirm: true }),
      );
    },
    async clearHistory(signal) {
      if (!account) throw new ApiFailure("local", "UNAUTHORIZED");
      return request(
        "/games/history/clear",
        gameHistoryDeletedResponseSchema,
        signal,
        inputForGame(gameHistoryClearRequestSchema, { confirm: true }),
      );
    },
  };
}
