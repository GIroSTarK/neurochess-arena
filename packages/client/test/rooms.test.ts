import { describe, expect, it, vi } from "vitest";

import { failures, guestFrame, pausedGame } from "../../../test/api-responses.js";
import { ApiFailure, createClient } from "../src/index.js";

const origin = "https://api.example.test";
const { gameId } = guestFrame.room.snapshot;
const account = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const invitation = "A".repeat(43);

class Socket extends EventTarget {
  send = vi.fn();
  close = vi.fn();
  frame(value: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(value) }));
  }
}

function setup(expectedIdentity = "guest") {
  const lifetime = new AbortController();
  const socket = new Socket();
  const createSocket = vi.fn(() => socket);
  const handlers = { message: vi.fn(), disconnected: vi.fn() };
  const fetch = vi.fn<typeof globalThis.fetch>();
  const onAccessLost = vi.fn();
  const client = createClient({
    origin,
    expectedIdentity,
    signal: lifetime.signal,
    createSocket,
    fetch,
    onAccessLost,
  });

  return { client, lifetime, socket, createSocket, handlers, fetch, onAccessLost };
}

describe("private room transport", () => {
  it("rejects an invalid game ID synchronously without starting a connection or reconnect", () => {
    const { client, handlers, createSocket } = setup();
    expect(() => client.rooms.connect("bad-id", handlers)).toThrow(
      expect.objectContaining({ name: "ApiFailure", kind: "malformed" }),
    );
    expect(createSocket).not.toHaveBeenCalled();
    expect(handlers.disconnected).not.toHaveBeenCalled();
    expect(handlers.message).not.toHaveBeenCalled();
  });
  it("rejects an invalid expected identity when constructing the public client", () => {
    expect(() => setup("bad-account")).toThrow(ApiFailure);
  });
  it("uses POST bodies for admission and preserves the authorized slot conflict", async () => {
    const { client, fetch } = setup();
    fetch
      .mockResolvedValueOnce(Response.json({ status: "joinable" }))
      .mockResolvedValueOnce(Response.json(failures.conflict, { status: 409 }))
      .mockResolvedValueOnce(Response.json(guestFrame.room));
    const join = { invitation, commandId: account };
    await client.rooms.resolve(invitation);
    await expect(client.rooms.join(join)).rejects.toMatchObject({
      code: "GAME_CONFLICT",
      currentSnapshot: pausedGame,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    await expect(client.rooms.join(join)).resolves.toEqual(guestFrame.room);

    for (const [url, init] of fetch.mock.calls) {
      expect(url instanceof Request ? url.url : url.toString()).not.toContain(invitation);
      expect(init).toMatchObject({ method: "POST", referrerPolicy: "no-referrer" });
      expect(init?.body).toContain(invitation);
    }
  });
  it("classifies an inconsistent slot conflict as malformed without releasing the position", async () => {
    const { client, fetch } = setup();
    const currentSnapshot = { ...pausedGame, turn: "black" };
    fetch.mockResolvedValueOnce(
      Response.json({ ...failures.conflict, currentSnapshot }, { status: 409 }),
    );
    await expect(client.rooms.join({ invitation, commandId: account })).rejects.toMatchObject({
      kind: "malformed",
      currentSnapshot: undefined,
    });
  });
  it("rejects inconsistent owners and invitation replies", async () => {
    const { client, fetch } = setup(account);
    const room = {
      ...guestFrame.room,
      state: "waiting",
      snapshot: pausedGame,
      invitationAvailable: true,
      viewer: { color: "white", isOwner: true },
    };
    fetch
      .mockResolvedValueOnce(Response.json({ room, invitation }))
      .mockResolvedValueOnce(Response.json({ room, invitation }))
      .mockResolvedValueOnce(Response.json({ room, invitation }));
    await expect(
      client.rooms.create({ operationId: account, ownerColor: "black" }),
    ).rejects.toMatchObject({ kind: "malformed" });
    await expect(
      client.rooms.invitation({ gameId, commandId: account, expectedVersion: 0, action: "revoke" }),
    ).rejects.toMatchObject({ kind: "malformed" });
    await expect(
      client.rooms.invitation({
        gameId,
        commandId: account,
        expectedVersion: 1,
        action: "replace",
      }),
    ).rejects.toMatchObject({ kind: "malformed" });
  });
  it.each(["guest", account])(
    "subscribes once as %s and rejects foreign room events",
    async (expectedIdentity) => {
      const { client, createSocket, socket, handlers } = setup(expectedIdentity);
      client.rooms.connect(gameId, handlers);
      await Promise.resolve();
      expect(createSocket).toHaveBeenCalledWith("wss://api.example.test/rooms/realtime");
      socket.dispatchEvent(new Event("open"));
      expect(socket.send).toHaveBeenCalledExactlyOnceWith(
        JSON.stringify({ protocol: 1, type: "subscribe", gameId, expectedIdentity }),
      );
      socket.frame(guestFrame);
      expect(handlers.message).toHaveBeenCalledWith(guestFrame);
      socket.frame({ protocol: 1, type: "revision", gameId: account, version: 3 });
      socket.frame(guestFrame);
      expect(handlers.message).toHaveBeenCalledOnce();
      expect(handlers.disconnected).toHaveBeenCalledOnce();
      expect(socket.close).toHaveBeenCalledOnce();
      expect(createSocket).toHaveBeenCalledOnce();
    },
  );
  it("cancels the pending identity check when a subscription is closed", async () => {
    const { lifetime, createSocket, handlers } = setup();
    const pending = Promise.withResolvers<void>();
    const verify = vi.fn<(signal: AbortSignal) => Promise<void>>(() => pending.promise);
    const client = createClient({
      origin,
      expectedIdentity: "guest",
      signal: lifetime.signal,
      verify,
      createSocket,
    });
    const close = client.rooms.connect(gameId, handlers);
    close();
    expect(verify.mock.calls[0]?.[0].aborted).toBe(true);
    expect(lifetime.signal.aborted).toBe(false);
    pending.resolve();
    await Promise.resolve();
    expect(createSocket).not.toHaveBeenCalled();
  });

  it("retires a connecting socket before dispatch and ignores callbacks after departure", async () => {
    const { client, lifetime, createSocket, socket, handlers } = setup();
    const caller = new AbortController();
    client.rooms.connect(gameId, handlers, caller.signal);
    caller.abort();
    await Promise.resolve();
    expect(createSocket).not.toHaveBeenCalled();
    const close = client.rooms.connect(gameId, handlers);
    await Promise.resolve();
    lifetime.abort();
    close();
    socket.frame(guestFrame);
    expect(socket.close).toHaveBeenCalledOnce();
    expect(handlers.disconnected).not.toHaveBeenCalled();
    expect(handlers.message).not.toHaveBeenCalled();
  });
  it("ends a denied subscription without scheduling reconnect", async () => {
    const { client, createSocket, socket, handlers, onAccessLost } = setup();
    client.rooms.connect(gameId, handlers);
    await Promise.resolve();
    socket.dispatchEvent(new Event("open"));
    socket.frame({ protocol: 1, type: "access_lost" });
    socket.frame(guestFrame);
    expect(handlers.message).toHaveBeenCalledOnce();
    expect(onAccessLost).toHaveBeenCalledOnce();
    expect(handlers.disconnected).not.toHaveBeenCalled();
    expect(createSocket).toHaveBeenCalledOnce();
  });
});
