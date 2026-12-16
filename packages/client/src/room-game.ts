import {
  gameErrorCodeSchema,
  gameParamsSchema,
  roomErrorResponseSchema,
  roomInvitationRequestSchema,
  roomIssuedResponseSchema,
  type RoomView,
  roomViewSchema,
} from "@neurochess/contracts";
import type { z } from "zod";

import { ApiFailure, RoomFailure } from "./errors.js";
import type { GameCommandApi } from "./game-command-api.js";
import { inputForGame, roomViewFor, snapshotFor } from "./game-validation.js";
import { createGames } from "./games.js";
import { identityOptions, type PublicIdentity } from "./identity.js";
import { apiOrigin, createHttpRequest } from "./transport/http.js";

export interface RoomGameApi extends Pick<GameCommandApi, "move" | "lifecycle" | "replay" | "pgn"> {
  read(this: void, gameId: string, signal: AbortSignal): Promise<RoomView>;
  invitation(
    this: void,
    command: z.infer<typeof roomInvitationRequestSchema>,
    signal: AbortSignal,
  ): Promise<z.infer<typeof roomIssuedResponseSchema>>;
}

export function createRoomOperations(
  baseUrl: string,
  identity: PublicIdentity,
  fetcher?: typeof fetch,
): Pick<RoomGameApi, "read" | "invitation"> {
  const base = apiOrigin(baseUrl, () => new ApiFailure("malformed"));
  const options = { identity, ...(fetcher ? { fetch: fetcher } : {}) };
  const roomRequest = createHttpRequest({
    baseUrl: base,
    ...identityOptions(options),
    errors: {
      schema: roomErrorResponseSchema,
      failure: (kind) => new ApiFailure(kind),
      isFailure: (error): error is ApiFailure | RoomFailure =>
        error instanceof ApiFailure || error instanceof RoomFailure,
      fromResponse(error, gameId: string | undefined, metadata) {
        const code = gameErrorCodeSchema.safeParse(error.code);
        if (!code.success) return new RoomFailure("api", error.code, { metadata });
        if (error.code === "UNAUTHORIZED" || error.code === "PROFILE_REQUIRED") identity.lost?.();
        return new ApiFailure("api", code.data, {
          metadata,
          currentSnapshot:
            error.code === "GAME_CONFLICT" ? snapshotFor(error.currentSnapshot, gameId) : undefined,
        });
      },
    },
  });
  return {
    async read(gameId, signal) {
      const key = inputForGame(gameParamsSchema, { gameId }).gameId.toLowerCase();
      return roomViewFor(
        await roomRequest(`/rooms/${key}`, roomViewSchema, signal, undefined, {
          errorContext: key,
        }),
        key,
      );
    },
    async invitation(command, signal) {
      if (identity.intent !== "account") throw new ApiFailure("local", "UNAUTHORIZED");
      const body = inputForGame(roomInvitationRequestSchema, command);
      const key = body.gameId.toLowerCase();
      const issued = await roomRequest(
        `/rooms/${key}/invitation`,
        roomIssuedResponseSchema,
        signal,
        body,
        { errorContext: key },
      );
      roomViewFor(issued.room, key);
      const replacing = body.action === "replace";
      if (
        !issued.room.viewer.isOwner ||
        issued.room.snapshot.version !== body.expectedVersion + 1 ||
        issued.room.snapshot.state !== "paused" ||
        issued.room.state !== "waiting" ||
        replacing !== (issued.invitation !== null) ||
        issued.room.invitationAvailable !== replacing
      ) {
        throw new ApiFailure("malformed");
      }
      return issued;
    },
  };
}

export function createRoomGameApi(
  baseUrl: string,
  identity: PublicIdentity,
  fetcher?: typeof fetch,
): RoomGameApi {
  const games = createGames(baseUrl, { identity, ...(fetcher ? { fetch: fetcher } : {}) });
  return {
    ...createRoomOperations(baseUrl, identity, fetcher),
    move: games.move,
    async lifecycle(command, signal) {
      if (command.action !== "resign" && command.action !== "abort") {
        throw new ApiFailure("malformed");
      }
      return games.lifecycle(command, signal);
    },
    replay: games.replay,
    pgn: games.pgn,
  };
}
