import {
  createRoomRequestSchema,
  guestSessionResponseSchema,
  roomCreationOperationSchema,
  roomErrorResponseSchema,
  roomIssuedResponseSchema,
  roomJoinRequestSchema,
  roomResolutionRequestSchema,
  roomResolutionSchema,
  roomViewSchema,
} from "@neurochess/contracts";
import type { z } from "zod";

import { RoomFailure } from "./errors.js";
import { roomViewFor, snapshotFor } from "./game-validation.js";
import { identityOptions, type TransportOptions } from "./identity.js";
import { apiOrigin, createHttpRequest, validated as validate } from "./transport/http.js";

function validated<T>(schema: z.ZodType<T>, value: unknown) {
  return validate(schema, value, () => new RoomFailure("malformed"));
}

function roomData<T>(read: () => T): T {
  try {
    return read();
  } catch {
    throw new RoomFailure("malformed");
  }
}

export function createRoomApi(baseUrl: string, options: TransportOptions = {}) {
  const { identity } = options;
  const request = createHttpRequest({
    baseUrl: apiOrigin(baseUrl, () => new RoomFailure("malformed")),
    ...identityOptions(options),
    errors: {
      schema: roomErrorResponseSchema,
      failure: (kind) => new RoomFailure(kind),
      isFailure: (error): error is RoomFailure => error instanceof RoomFailure,
      fromResponse(error, _, metadata) {
        if (error.code === "UNAUTHORIZED" || error.code === "PROFILE_REQUIRED") identity?.lost?.();
        return new RoomFailure("api", error.code, {
          metadata,
          currentSnapshot:
            error.code === "GAME_CONFLICT"
              ? roomData(() => snapshotFor(error.currentSnapshot))
              : undefined,
        });
      },
    },
  });
  function requireIdentity(account = false) {
    if (!identity || (account && identity.intent !== "account")) {
      throw new RoomFailure("local", "UNAUTHORIZED");
    }
  }

  return {
    async operation(this: void, signal: AbortSignal) {
      requireIdentity(true);
      return request("/rooms/creation-operation", roomCreationOperationSchema, signal, {});
    },
    async create(this: void, input: z.infer<typeof createRoomRequestSchema>, signal: AbortSignal) {
      requireIdentity(true);
      const body = validated(createRoomRequestSchema, input);
      const issued = await request("/rooms", roomIssuedResponseSchema, signal, body);
      roomData(() => roomViewFor(issued.room));
      if (
        !issued.room.viewer.isOwner ||
        issued.room.ownerColor !== body.ownerColor ||
        (issued.invitation && !issued.room.invitationAvailable)
      ) {
        throw new RoomFailure("malformed");
      }
      return issued;
    },
    async resolve(this: void, invitation: string, signal: AbortSignal) {
      return request(
        "/rooms/invitations/resolve",
        roomResolutionSchema,
        signal,
        validated(roomResolutionRequestSchema, { invitation }),
      );
    },
    async bootstrap(signal: AbortSignal) {
      requireIdentity();
      if (identity?.intent === "guest") {
        await request("/guest-session", guestSessionResponseSchema, signal, {});
      }
    },
    async join(this: void, input: z.infer<typeof roomJoinRequestSchema>, signal: AbortSignal) {
      requireIdentity();
      const room = await request(
        "/rooms/join",
        roomViewSchema,
        signal,
        validated(roomJoinRequestSchema, input),
      );
      roomData(() => roomViewFor(room));
      if (room.state !== "joined" || room.viewer.isOwner) throw new RoomFailure("malformed");
      return room;
    },
  };
}

export type RoomApi = ReturnType<typeof createRoomApi>;
