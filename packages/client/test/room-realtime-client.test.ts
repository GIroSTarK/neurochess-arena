import { describe, expect, it, vi } from "vitest";

import { ACCOUNT, GAME_ID, joined, OTHER_GAME_ID, testClient } from "./fixtures.js";

class Socket extends EventTarget {
  send = vi.fn();
  close = vi.fn();
  frame(value: unknown) {
    this.dispatchEvent(
      new MessageEvent("message", {
        data: typeof value === "string" ? value : JSON.stringify(value),
      }),
    );
  }
}

async function harness() {
  const socket = new Socket();
  const factory = vi.fn(() => socket);
  const abort = new AbortController();
  const lost = vi.fn();
  const client = testClient({
    origin: "https://api.example.com",
    expectedIdentity: ACCOUNT,
    signal: abort.signal,
    onAccessLost: lost,
    createSocket: factory,
  }).rooms;
  const handlers = { message: vi.fn(), disconnected: vi.fn() };
  const close = client.connect(GAME_ID, handlers);
  await Promise.resolve();
  socket.dispatchEvent(new Event("open"));

  return { socket, factory, abort, handlers, close, lost };
}
describe("validated room realtime client", () => {
  it("rejects an invalid account subscription synchronously without reconnecting", () => {
    const createSocket = vi.fn<() => WebSocket>();
    const verify = vi.fn<() => Promise<void>>();
    const disconnected = vi.fn();
    expect(() =>
      testClient({ expectedIdentity: "bad-account", verify, createSocket }).rooms.connect(GAME_ID, {
        message: vi.fn(),
        disconnected,
      }),
    ).toThrow(
      expect.objectContaining({ name: "ApiFailure", kind: "local", code: "INVALID_REQUEST" }),
    );
    expect(verify).not.toHaveBeenCalled();
    expect(createSocket).not.toHaveBeenCalled();
    expect(disconnected).not.toHaveBeenCalled();
  });
  it("sends only a protocol subscription with an observed identity over the fixed cookie URL", async () => {
    const h = await harness();
    expect(h.factory).toHaveBeenCalledWith("wss://api.example.com/rooms/realtime");
    expect(JSON.parse(h.socket.send.mock.calls[0]![0] as string)).toEqual({
      protocol: 1,
      type: "subscribe",
      gameId: GAME_ID,
      expectedIdentity: ACCOUNT,
    });
    h.socket.frame({ protocol: 1, type: "snapshot", room: joined });
    expect(h.handlers.message).toHaveBeenCalledWith({
      protocol: 1,
      type: "snapshot",
      room: joined,
    });
    h.close();
  });
  it.each([
    "not-json",
    { protocol: 2, type: "access_lost" },
    { protocol: 1, type: "revision", gameId: OTHER_GAME_ID, version: 1 },
    {
      protocol: 1,
      type: "snapshot",
      room: { ...joined, snapshot: { ...joined.snapshot, fen: "bad" } },
    },
  ])("rejects malformed or cross-game frames without forwarding data: %j", async (frame) => {
    const h = await harness();
    h.socket.frame(frame);
    expect(h.handlers.message).not.toHaveBeenCalled();
    expect(h.handlers.disconnected).toHaveBeenCalledOnce();
    expect(h.socket.close).toHaveBeenCalledOnce();
  });
  it("retires every socket callback on departure or identity loss", async () => {
    const h = await harness();
    h.abort.abort();
    h.socket.frame({ protocol: 1, type: "snapshot", room: joined });
    h.socket.dispatchEvent(new Event("close"));
    expect(h.handlers.message).not.toHaveBeenCalled();
    expect(h.handlers.disconnected).not.toHaveBeenCalled();
    expect(h.socket.close).toHaveBeenCalledOnce();
  });
  it("forwards access loss once before closing and refreshing observed identity", async () => {
    const h = await harness();
    h.socket.frame({ protocol: 1, type: "access_lost" });
    expect(h.handlers.message).toHaveBeenCalledWith({ protocol: 1, type: "access_lost" });
    expect(h.lost).toHaveBeenCalledOnce();
    h.socket.frame({ protocol: 1, type: "snapshot", room: joined });
    expect(h.handlers.message).toHaveBeenCalledOnce();
  });
});
