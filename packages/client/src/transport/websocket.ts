import {
  roomClientMessageSchema,
  type RoomServerMessage,
  roomServerMessageSchema,
} from "@neurochess/contracts";

import { ApiFailure } from "../errors.js";
import { roomViewFor } from "../game-validation.js";
import type { PublicIdentity } from "../identity.js";

import { apiOrigin } from "./http.js";

export type RoomSocket = Pick<
  WebSocket,
  "addEventListener" | "removeEventListener" | "send" | "close"
>;
export interface RoomHandlers {
  message(message: RoomServerMessage): void;
  disconnected(): void;
}

export interface RoomRealtime {
  connect(this: void, gameId: string, handlers: RoomHandlers, signal?: AbortSignal): () => void;
}

export function createRoomRealtime(
  baseUrl: string,
  identity: PublicIdentity,
  createSocket: (url: string) => RoomSocket = (url) => new WebSocket(url),
): RoomRealtime {
  const url = apiOrigin(baseUrl, () => new ApiFailure("malformed"));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/rooms/realtime";

  return {
    connect(gameId, handlers, signal) {
      const subscription = roomClientMessageSchema.safeParse({
        protocol: 1,
        type: "subscribe",
        gameId,
        expectedIdentity: identity.intent === "account" ? identity.expectedAccount : "guest",
      });
      if (!subscription.success) throw new ApiFailure("malformed");
      gameId = subscription.data.gameId.toLowerCase();
      let retired = false;
      let socket: RoomSocket | null = null;
      const verification = new AbortController();
      const close = () => {
        if (retired) return;
        retired = true;
        verification.abort();
        identity.signal.removeEventListener("abort", close);
        signal?.removeEventListener("abort", close);
        if (!socket) return;
        socket.removeEventListener("open", open);
        socket.removeEventListener("message", message);
        socket.removeEventListener("error", disconnected);
        socket.removeEventListener("close", disconnected);
        socket.close();
      };
      const disconnected = () => {
        if (retired) return;
        close();
        handlers.disconnected();
      };
      const open = () => {
        if (retired || identity.signal.aborted) return;

        try {
          socket?.send(JSON.stringify({ ...subscription.data, gameId }));
        } catch {
          disconnected();
        }
      };
      const message = (event: { readonly data: unknown }) => {
        if (retired || identity.signal.aborted) return;
        let frame: RoomServerMessage;

        try {
          if (typeof event.data !== "string" || event.data.length > 2_000_000) throw new Error();
          frame = roomServerMessageSchema.parse(JSON.parse(event.data) as unknown);

          if (frame.type === "snapshot" || frame.type === "update") roomViewFor(frame.room, gameId);
          else if ("gameId" in frame && frame.gameId !== gameId) throw new Error();
        } catch {
          disconnected();

          return;
        }

        handlers.message(frame);

        if (frame.type === "access_lost") {
          close();
          identity.lost?.();
        } else if (frame.type === "error") disconnected();
      };
      if (identity.signal.aborted || signal?.aborted) return close;
      identity.signal.addEventListener("abort", close, { once: true });
      signal?.addEventListener("abort", close, { once: true });
      void identity
        .verify(verification.signal)
        .then(() => {
          if (retired || identity.signal.aborted) {
            close();

            return;
          }

          socket = createSocket(url.href);
          socket.addEventListener("open", open);
          socket.addEventListener("message", message);
          socket.addEventListener("error", disconnected);
          socket.addEventListener("close", disconnected);
        })
        .catch(disconnected);

      return close;
    },
  };
}
