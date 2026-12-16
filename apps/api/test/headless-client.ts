import { randomUUID } from "node:crypto";

import { createClient, type NeurochessClient, type RoomSocket } from "@neurochess/client";
import type { AiGameConfiguration, GameSnapshot } from "@neurochess/contracts";
import { expect } from "vitest";
import WebSocket from "ws";

import { AccountGameHarness } from "./account-game-helpers.js";
import { type TestApi, WEB_ORIGIN } from "./helpers.js";

type Options = Parameters<AccountGameHarness["createAuthenticatedApi"]>[0];

export class ClientHarness extends AccountGameHarness {
  private readonly lifetimes = new Set<AbortController>();

  async start(options: Options = {}) {
    const api = await this.createAuthenticatedApi({
      sandboxEnabled: false,
      trustedProxyIp: "127.0.0.1",
      repository: (repository) => ({
        ...repository,
        createGuest: async (hash, ttl) => {
          const guest = await repository.createGuest(hash, ttl);
          this.guestIds.add(guest.id);
          return guest;
        },
      }),
      ...options,
    });
    await api.app.listen({ host: "127.0.0.1", port: 0 });
    return api;
  }

  async client(api: TestApi, session: { cookie: string } = { cookie: "" }) {
    const address = api.app.server.address();
    if (!address || typeof address === "string") throw new Error("Missing HTTP listener");
    const origin = `http://localhost:${address.port}`;
    const lifetime = new AbortController();
    this.lifetimes.add(lifetime);
    const headers = () => ({
      origin: WEB_ORIGIN,
      "x-forwarded-for": this.ip,
      cookie: session.cookie,
    });
    const responses: { intercept?: (path: string, response: Response) => Promise<void> } = {};
    const transport: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin !== origin) throw new Error("Unexpected API origin");
      for (const [name, value] of Object.entries(headers())) request.headers.set(name, value);
      const response = await fetch(request);
      for (const value of response.headers.getSetCookie()) {
        const pair = value.split(";")[0]!;
        const prefix = pair.slice(0, pair.indexOf("=") + 1);
        const keep = session.cookie.split("; ").filter((item) => item && !item.startsWith(prefix));
        if (pair !== prefix) keep.push(pair);
        session.cookie = keep.join("; ");
      }
      await responses.intercept?.(url.pathname, response);
      return response;
    };

    const options = { origin, signal: lifetime.signal, fetch: transport };
    const observer = createClient({ ...options, expectedIdentity: "guest" });
    const initial = await observer.auth.session();
    const client = createClient({
      ...options,
      expectedIdentity: initial?.user.id ?? "guest",
      async verify(signal) {
        const current = await observer.auth.session(signal);
        if (
          current?.user.id !== initial?.user.id ||
          current?.session.generation !== initial?.session.generation
        ) {
          lifetime.abort();
        }
      },
      onAccessLost: () => lifetime.abort(),
      // ws supports browser event listeners but its options overload excludes the DOM boolean.
      createSocket: (url) =>
        new WebSocket(url, { headers: headers(), family: 4 }) as unknown as RoomSocket,
    });
    if (!session.cookie) await client.auth.bootstrapGuest();
    return {
      client,
      lifetime,
      responses,
      session,
      loseReply(path: string) {
        responses.intercept = async (pathname, response) => {
          if (pathname !== path || !response.ok) return;
          delete responses.intercept;
          await response.arrayBuffer();
          throw new Error("Lost acknowledgement after commit");
        };
      },
    };
  }

  async room(owner: NeurochessClient) {
    const { operationId } = await owner.rooms.operation();
    const { room, invitation } = await owner.rooms.create({ operationId, ownerColor: "white" });
    this.roomIds.add(room.snapshot.gameId);
    if (!invitation) throw new Error("Missing invitation");
    expect(room).toMatchObject({ state: "waiting", snapshot: { state: "paused", version: 0 } });
    return { gameId: room.snapshot.gameId, invitation };
  }

  override async dispose() {
    for (const lifetime of this.lifetimes) lifetime.abort();
    this.lifetimes.clear();
    await super.dispose();
  }
}

export function revision({ gameId, version }: GameSnapshot) {
  return { gameId, expectedVersion: version, commandId: randomUUID() };
}

export async function acquire(client: NeurochessClient, snapshot: GameSnapshot) {
  const controllerId = randomUUID();
  const claimed = await client.games.controller({
    action: "acquire",
    gameId: snapshot.gameId,
    expectedVersion: snapshot.version,
    controllerId,
  });
  expect(claimed).toEqual(snapshot);
  return controllerId;
}

export async function startGame(client: NeurochessClient, configuration: AiGameConfiguration) {
  const { snapshot } = await client.games.create(configuration);
  return { snapshot, controllerId: await acquire(client, snapshot) };
}
