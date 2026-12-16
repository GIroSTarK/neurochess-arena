import { createClient } from "@neurochess/client";

export function nodeClient(origin: string, signal: AbortSignal) {
  return createClient({
    origin,
    expectedIdentity: "guest",
    signal,
    fetch,
    createSocket: (url) => new WebSocket(url),
  });
}
