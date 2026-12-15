import { strict as assert } from "node:assert";
import { AsyncLocalStorage } from "node:async_hooks";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";

import type { GameRepository } from "@neurochess/database";
import { Pool, type QueryConfig } from "pg";

import { integrationDatabase } from "../database.js";

interface Sample {
  sql: number;
  transactions: number;
  histories: number;
  locks: { name: string; acquire: number; hold: number }[];
}
const current = new AsyncLocalStorage<Sample>();

export function measuredDatabase() {
  const connection = integrationDatabase();
  const { db } = connection;
  assert("$client" in db && db.$client instanceof Pool);
  // Count at the driver boundary, including auth, BEGIN and COMMIT. Never
  // collect statements or parameters. Timers outside the request have no sample.
  db.$client.on("connect", (client) => {
    client.query = new Proxy(client.query.bind(client), {
      apply(query, receiver, args: [string | QueryConfig, ...unknown[]]): unknown {
        const sample = current.getStore();
        if (sample) {
          const text = typeof args[0] === "string" ? args[0] : args[0].text;
          sample.sql++;
          if (/^begin\b/i.test(text)) sample.transactions++;
          if (/\bfrom "moves"/i.test(text)) sample.histories++;
        }
        return Reflect.apply(query, receiver, args);
      },
    });
  });
  return connection;
}

export function measuredRepository(repository: GameRepository): GameRepository {
  return {
    ...repository,
    async write(action) {
      const sample = current.getStore();
      if (!sample) return repository.write(action);
      const acquired: { name: string; start: number; end: number }[] = [];
      async function timeLock<T>(name: string, lock: () => Promise<T>) {
        const start = performance.now();
        const result = await lock();
        acquired.push({ name, start, end: performance.now() });
        return result;
      }
      const result = await repository.write((tx) =>
        action({
          ...tx,
          lockGame: (id) => timeLock("game", () => tx.lockGame(id)),
          lockSharedRooms: () => timeLock("rooms", () => tx.lockSharedRooms()),
        }),
      );
      const committed = performance.now();
      for (const { name, start, end } of acquired) {
        sample.locks.push({ name, acquire: end - start, hold: committed - end });
      }
      return result;
    },
  };
}

export function summary(values: number[]) {
  assert(values.length > 0);
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
  return {
    n: sorted.length,
    median: Number(median.toFixed(3)),
    p95: Number(sorted[Math.ceil(sorted.length * 0.95) - 1]!.toFixed(3)),
  };
}

export const repetitions = 20;

export async function measure(
  name: string,
  operation: () => Promise<number>,
  prepare?: () => Promise<void>,
) {
  const loop = monitorEventLoopDelay({ resolution: 1 });
  const results: (Sample & { elapsed: number; cpu: number; bytes: number })[] = [];
  try {
    for (let index = 0; index < repetitions; index++) {
      await prepare?.();
      loop.enable();
      await delay(2);
      const sample: Sample = { sql: 0, transactions: 0, histories: 0, locks: [] };
      const cpu = process.cpuUsage();
      const start = performance.now();
      const bytes = await current.run(sample, operation);
      const elapsed = performance.now() - start;
      const { user, system } = process.cpuUsage(cpu);
      results.push({ ...sample, elapsed, cpu: (user + system) / 1000, bytes });
      // Let the histogram sample synchronous restore work between repetitions.
      await delay(1);
      loop.disable();
    }
  } finally {
    loop.disable();
  }
  const locks = results.flatMap((result) => result.locks);
  const metrics = (key: "elapsed" | "cpu" | "bytes" | "sql" | "transactions" | "histories") =>
    summary(results.map((result) => result[key]));
  assert(loop.count > 0);
  if (name !== "restore") assert(results.every((sample) => sample.sql > 0));
  return {
    name,
    wallMs: metrics("elapsed"),
    cpuMs: metrics("cpu"),
    meanCpuMs: Number(
      (results.reduce((total, result) => total + result.cpu, 0) / results.length).toFixed(3),
    ),
    loopMs: { n: loop.count, median: loop.percentile(50) / 1e6, p95: loop.percentile(95) / 1e6 },
    bytes: metrics("bytes"),
    sql: metrics("sql"),
    transactions: metrics("transactions"),
    historyReads: metrics("histories"),
    locks: Array.from(
      Map.groupBy(locks, (lock) => lock.name),
      ([lock, samples]) => ({
        lock,
        acquireMs: summary(samples.map((item) => item.acquire)),
        holdMs: summary(samples.map((item) => item.hold)),
      }),
    ),
  };
}
