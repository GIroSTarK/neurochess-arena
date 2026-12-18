import { randomUUID } from "node:crypto";

import { createGameRepository } from "@neurochess/database";
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import {
  countReads,
  measure,
  measuredDatabase,
  measuredRepository,
  repetitions,
  summary,
} from "../../../test/performance/backend-metrics.js";

it("counts one SELECT per referenced table including joins and nested lease checks", async () => {
  const connection = measuredDatabase();
  try {
    const repository = createGameRepository(connection);
    const reads = await countReads(async () => {
      await repository.write(async (tx) => {
        await tx.getAiWriteAuthority(
          { guestSessionId: randomUUID() },
          { gameId: randomUUID(), controllerId: randomUUID() },
        );
        await tx.getInvocationRevision(randomUUID(), 0);
      });
    });
    expect(reads).toMatchObject({
      guest_sessions: 1,
      ai_controllers: 1,
      ai_turns: 1,
      model_invocations: 1,
    });
  } finally {
    await connection.close();
  }
});

it("counts the measured transaction and excludes preparation queries", async () => {
  const connection = measuredDatabase();
  try {
    const repository = measuredRepository(createGameRepository(connection));
    const gameId = randomUUID();
    const result = await measure(
      "probe",
      async () => {
        await repository.write(async (tx) => {
          await tx.lockSharedRooms();
          await tx.getMoves(gameId);
        });
        return 0;
      },
      async () => {
        await connection.db.execute(sql`select 1`);
      },
    );
    expect(result.sql).toEqual({ n: repetitions, median: 4, p95: 4 });
    expect(result.transactions).toEqual({ n: repetitions, median: 1, p95: 1 });
    expect(result.historyReads).toEqual(result.transactions);
    expect(result.writeTransactionMs?.n).toBe(repetitions);
    expect(result.locks).toMatchObject([
      { lock: "rooms", acquireMs: { n: repetitions }, holdMs: { n: repetitions } },
    ]);
  } finally {
    await connection.close();
  }
});

it("uses the midpoint median and nearest-rank p95 without discarding outliers", () => {
  const values = Array.from({ length: 20 }, (_, i) => 20 - i);
  expect(summary(values)).toEqual({ n: 20, median: 10.5, p95: 19 });
  expect(summary([0.3, 2.7, 0.1])).toEqual({ n: 3, median: 0.3, p95: 2.7 });
});
