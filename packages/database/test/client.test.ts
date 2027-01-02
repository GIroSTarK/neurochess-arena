import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import { it } from "vitest";

import { createDatabase } from "../src/client.js";

async function probeReadiness(onConnect: (socket: Socket) => void) {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    onConnect(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test address");
  const database = createDatabase(`postgresql://fixture:fixture@127.0.0.1:${address.port}/fixture`);
  const deadline = new AbortController();

  try {
    return await Promise.race([
      database.check().then(
        () => "ready",
        () => "unavailable",
      ),
      delay(5_500, "unbounded", { signal: deadline.signal }),
    ]);
  } finally {
    deadline.abort();
    for (const socket of sockets) socket.destroy();
    server.close();
    await database.close();
  }
}

it.concurrent(
  "readiness fails when an established PostgreSQL connection stops answering queries",
  async ({ expect }) => {
    let queryReceived = false;
    const result = await probeReadiness((socket) => {
      socket.once("data", () => {
        // Minimal successful PostgreSQL startup followed by a deliberately stalled SELECT.
        socket.write(Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 0, 90, 0, 0, 0, 5, 73]));
        socket.once("data", () => {
          queryReceived = true;
        });
      });
    });
    expect(queryReceived).toBe(true);
    expect(result).toBe("unavailable");
  },
  10_000,
);

it.concurrent(
  "readiness fails within its connection deadline when PostgreSQL accepts TCP but stalls",
  async ({ expect }) => {
    let connected = false;
    const result = await probeReadiness(() => {
      connected = true;
    });
    expect(connected).toBe(true);
    expect(result).toBe("unavailable");
  },
  10_000,
);
