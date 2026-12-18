import {
  cleanupSharedRooms,
  gameAnalysisSamples,
  games,
  guestSessions,
  roomHistoryAccess,
} from "@neurochess/database";
import { eq, sql } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";

import { countTableQueries, measuredDatabase } from "../../../test/performance/backend-metrics.js";

import { analysisSample } from "./analysis-helpers.js";
import { RoomHistoryHarness } from "./room-history-helpers.js";

const harness = new RoomHistoryHarness(measuredDatabase);
afterEach(() => harness.dispose());

it.each(["clear", "account"])(
  "batches %s across owned and joined rooms without removing peer samples",
  async (action) => {
    const { api, owner, opponent, snapshot, service } = await harness.room();
    if (opponent.principal.kind !== "account") throw new Error("Expected account");
    const { db } = api.database;
    const userId = owner.principal.userId;
    const peerId = opponent.principal.userId;
    const joined = await harness.seedRoom(api, peerId, "white", {
      state: "aborted",
      opponent: owner.principal,
    });
    const last = await harness.seedRoom(api, userId, "white", {
      state: "completed",
      opponent: opponent.principal,
    });
    const active = await harness.seedRoom(api, userId, "white", {
      state: "active",
      opponent: opponent.principal,
    });
    for (const game of [snapshot, joined.snapshot, last.snapshot, active.snapshot]) {
      for (const player of [owner, opponent]) {
        const response = await harness.post(api, player.cookie, `/games/${game.gameId}/analysis`, {
          samples: [analysisSample(game)],
        });
        expect(response.statusCode).toBe(200);
      }
    }
    await service.deleteGame(opponent.principal, { gameId: last.snapshot.gameId, confirm: true });
    const { deletes } = await countTableQueries(async () => {
      if (action === "clear") await service.clearHistory(owner.principal, { confirm: true });
      else expect((await harness.deleteAccount(api, owner)).statusCode).toBe(200);
    });
    expect(await db.$count(games, eq(games.id, last.snapshot.gameId))).toBe(0);
    for (const table of [roomHistoryAccess, gameAnalysisSamples]) {
      const ids = async (id: string) =>
        (await db.select({ gameId: table.gameId }).from(table).where(eq(table.userId, id))).map(
          (row) => row.gameId,
        );
      expect(await ids(userId)).toEqual(action === "clear" ? [active.snapshot.gameId] : []);
      expect((await ids(peerId)).sort()).toEqual(
        [snapshot.gameId, joined.snapshot.gameId, active.snapshot.gameId].sort(),
      );
    }
    expect((await service.details(opponent.principal, active.snapshot.gameId)).snapshot.state).toBe(
      action === "clear" ? "active" : "aborted",
    );
    expect(deletes.room_history_access).toBe(1);
    expect(deletes.games).toBe(2); // Shared purge and separate solo deletion.
    if (action === "clear") expect(deletes.game_analysis_samples).toBe(1);
  },
);

it("skips guest scans for account-only history and its idempotent retry", async () => {
  const { owner, service } = await harness.room();
  const { reads } = await countTableQueries(async () => {
    await service.clearHistory(owner.principal, { confirm: true });
    await service.clearHistory(owner.principal, { confirm: true });
  });
  expect(reads.guest_sessions).toBeUndefined();
});

it("shares one follow-up scan across cleanup triggers arriving after candidate selection", async () => {
  const { api, owner, opponent, service } = await harness.room({ guest: true });
  if (opponent.principal.kind !== "guest") throw new Error("Expected guest");
  const first = opponent.principal.guestSessionId;
  const second = await harness.guest(api);
  const later = await harness.seedRoom(api, owner.principal.userId, "white", {
    state: "aborted",
    opponent: second.principal,
  });
  const { db } = api.database;
  await service.clearHistory(owner.principal, { confirm: true });
  const expire = (id: string) =>
    db
      .update(guestSessions)
      .set({ lastSeenAt: new Date(0), expiresAt: new Date(1) })
      .where(eq(guestSessions.id, id));
  await expire(first);
  const { reads } = await countTableQueries(async () => {
    const pending: Promise<void>[] = [];
    await db.transaction(async (tx) => {
      await tx.select().from(guestSessions).where(eq(guestSessions.id, first)).for("update");
      const {
        rows: [blocker],
      } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      pending.push(service.cleanupSharedRooms());
      await expect
        .poll(
          async () =>
            (
              await db.execute(sql`
        select 1 from pg_stat_activity where ${blocker!.pid} = any(pg_blocking_pids(pid))
      `)
            ).rows.length,
        )
        .toBeGreaterThan(0);
      await expire(second.id);
      pending.push(
        cleanupSharedRooms(api.database),
        service.cleanupSharedRooms(),
        service.cleanupSharedRooms(),
      );
    });
    await Promise.all(pending);
  });
  expect(await db.$count(games, eq(games.id, later.snapshot.gameId))).toBe(0);
  // Each candidate scan joins game_participants, as does each guest's locked game selection.
  expect(reads.game_participants).toBe(4);
});
