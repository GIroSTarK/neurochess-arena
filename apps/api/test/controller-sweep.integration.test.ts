import { operationsSnapshotSchema } from "@neurochess/contracts";
import { aiControllers, games } from "@neurochess/database";
import { eq, inArray, sql } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";

import { aiMatch, createTestGameService, output } from "./ai-turn-helpers.js";
import { ApiHarness } from "./helpers.js";
import { createScriptedAdapter } from "./providers/scripted-adapter.js";

const harness = new ApiHarness();
afterEach(async () => {
  await harness.dispose();
  vi.useRealTimers();
});

async function seedExpiredGames(corruptCount: number) {
  const api = await harness.createApi({
    requestLimits: { policies: { bootstrap: { ip: 200, principal: 200, inFlight: 10 } } },
    repository: (repository) => ({ ...repository, expiredAiControllers: async () => [] }),
  });
  const service = createTestGameService(api);
  const corrupt: string[] = [];

  for (let i = 0; i < corruptCount; i++) {
    const { principal } = await harness.guest(api);
    corrupt.push((await service.createAi(principal, aiMatch)).snapshot.gameId);
  }

  const { principal } = await harness.guest(api);
  const { snapshot } = await service.createAi(principal, aiMatch);
  const { db } = api.database;
  await db
    .update(games)
    .set({
      pgn: "private-corrupt-position",
      updatedAt: sql`'2020-01-01 00:00:00.123456+00'::timestamptz`,
    })
    .where(inArray(games.id, corrupt));
  await db
    .update(aiControllers)
    .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
    .where(inArray(aiControllers.gameId, [...corrupt, snapshot.gameId]));
  await harness.close(api);

  return { principal, gameId: snapshot.gameId, corrupt };
}

it("isolates a corrupt game at startup and counts the failed sweep without exposing its data", async () => {
  const { principal, gameId, corrupt } = await seedExpiredGames(1);
  const adapter = createScriptedAdapter({ provider: "openai", moves: [output("e2e4")] });
  const api = await harness.createApi({ aiAdapters: { openai: adapter } });
  await api.app.ready();
  expect(await createTestGameService(api).snapshot(principal, gameId)).toMatchObject({
    state: "paused",
    version: 1,
    moves: [],
  });
  expect(await api.database.db.$count(aiControllers, eq(aiControllers.gameId, corrupt[0]!))).toBe(
    1,
  );
  expect(adapter.moveCalls).toBe(0);
  const metrics = await api.app.inject("/internal/operations");
  expect(operationsSnapshotSchema.parse(metrics.json()).counters).toMatchObject({
    controllerSweepFailures: 1,
  });

  for (const value of [gameId, corrupt[0]!, principal.guestSessionId, "private-corrupt-position"]) {
    expect(metrics.body).not.toContain(value);
  }
});

it("advances beyond 100 persistently corrupt games with equal microsecond timestamps", async () => {
  const { principal, gameId } = await seedExpiredGames(101);
  const api = await harness.createApi();
  const service = createTestGameService(api);
  await service.expireControllers();
  expect((await service.snapshot(principal, gameId)).state).toBe("active");
  await service.expireControllers();
  expect(await service.snapshot(principal, gameId)).toMatchObject({ state: "paused", version: 1 });
});

it("waits for the next scheduled pass after a database outage", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const unavailable = vi.fn().mockRejectedValue(new Error("private-database-canary"));
  const api = await harness.createApi({
    repository: (repository) => ({ ...repository, expiredAiControllers: unavailable }),
  });
  await api.app.ready();
  await vi.advanceTimersByTimeAsync(1999);
  expect(unavailable).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(unavailable).toHaveBeenCalledTimes(2);
  const metrics = await api.app.inject("/internal/operations");
  expect(operationsSnapshotSchema.parse(metrics.json()).counters).toMatchObject({
    controllerSweepFailures: 2,
  });
  expect(metrics.body).not.toContain("private-database-canary");
});
