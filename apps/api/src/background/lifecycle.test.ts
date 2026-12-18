import { setImmediate } from "node:timers/promises";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { buildApp } from "../app.js";
import { createGameService } from "../games/service.js";
import { createGuestService } from "../guests/service.js";

import { createControllerExpiration } from "./controller-expiration.js";
import { createRoomCleanup } from "./room-cleanup.js";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});

afterEach(() => {
  vi.useRealTimers();
});

async function buildGameApp() {
  const expiredAiControllers = vi.fn(async () => []);
  const cleanupSharedRooms = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const games = createGameService(
    { read: vi.fn(), write: vi.fn(), expiredAiControllers, cleanupSharedRooms },
    { nodeEnv: "test", sandboxEnabled: false },
  );
  const app = await buildApp({
    readiness: { check: async () => undefined },
    webOrigin: "http://localhost:5173",
    gameApi: {
      games,
      guests: createGuestService({ createGuest: vi.fn(), renewGuest: vi.fn() }, 86_400),
    },
  });
  return { app, expiredAiControllers, cleanupSharedRooms };
}

it("starts both sweeps at API readiness, never during route registration", async () => {
  const { app, expiredAiControllers, cleanupSharedRooms } = await buildGameApp();
  try {
    await vi.advanceTimersByTimeAsync(30_000);
    expect(expiredAiControllers).not.toHaveBeenCalled();
    expect(cleanupSharedRooms).not.toHaveBeenCalled();
    await app.ready();
    expect(expiredAiControllers).toHaveBeenCalledTimes(1);
    expect(cleanupSharedRooms).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["controllers", "rooms"])(
  "stops scheduling before server drain and waits for %s",
  async (busy) => {
    const { app, expiredAiControllers, cleanupSharedRooms } = await buildGameApp();
    let timersAtDrain: number | undefined;
    app.addHook("preClose", async () => {
      timersAtDrain = vi.getTimerCount();
    });
    await app.ready();
    const pending = Promise.withResolvers<void>();
    if (busy === "controllers") {
      expiredAiControllers.mockImplementationOnce(async () => {
        await pending.promise;
        return [];
      });
    } else {
      cleanupSharedRooms.mockReturnValueOnce(pending.promise);
    }
    await vi.advanceTimersByTimeAsync(60_000);
    const closed = vi.fn();
    const closing = app.close().then(closed);
    try {
      await setImmediate();
      expect(timersAtDrain).toBe(0);
      expect(closed).not.toHaveBeenCalled();
      expect(expiredAiControllers).toHaveBeenCalledTimes(busy === "controllers" ? 2 : 31);
      expect(cleanupSharedRooms).toHaveBeenCalledTimes(busy === "rooms" ? 2 : 3);
    } finally {
      pending.resolve();
      await closing;
    }
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("shares the initial pass across starts and skips busy ticks without queuing a catch-up", async () => {
  const first = Promise.withResolvers<void>();
  const expireControllers = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  expireControllers.mockReturnValueOnce(first.promise);
  const task = createControllerExpiration({ expireControllers }, { error: vi.fn() });
  const started = vi.fn();
  const initial = task.start().then(started);
  const repeated = task.start().then(started);

  await vi.advanceTimersByTimeAsync(5_000);
  expect(expireControllers).toHaveBeenCalledTimes(1);
  expect(started).not.toHaveBeenCalled();
  first.resolve();
  await Promise.all([initial, repeated]);
  await task.start();
  await vi.advanceTimersByTimeAsync(999);
  expect(expireControllers).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(expireControllers).toHaveBeenCalledTimes(2);
  task.stopScheduling();
  expect(vi.getTimerCount()).toBe(0);
});

it("reports failures without private details and retries only on the next scheduled pass", async () => {
  const failure = new Error("private-database-canary");
  const cleanupSharedRooms = vi
    .fn<() => Promise<void>>()
    .mockImplementationOnce(() => {
      throw failure;
    })
    .mockRejectedValueOnce(failure)
    .mockResolvedValue(undefined);
  const error = vi.fn();
  const task = createRoomCleanup({ cleanupSharedRooms }, { error });
  await task.start();
  await vi.advanceTimersByTimeAsync(29_999);
  expect(cleanupSharedRooms).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(cleanupSharedRooms).toHaveBeenCalledTimes(2);
  expect(error.mock.calls).toEqual([
    ["Shared room cleanup failed"],
    ["Shared room cleanup failed"],
  ]);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(cleanupSharedRooms).toHaveBeenCalledTimes(3);
  expect(error).toHaveBeenCalledTimes(2);
  task.stopScheduling();
});

it("keeps the next controller sweep scheduled even if failure reporting throws", async () => {
  const expireControllers = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error("private-database-canary"))
    .mockResolvedValue(undefined);
  const task = createControllerExpiration(
    { expireControllers },
    {
      error() {
        throw new Error("logger unavailable");
      },
    },
  );
  await task.start();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(expireControllers).toHaveBeenCalledTimes(2);
  task.stopScheduling();
});
