import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

import { createGameRepository, type DatabaseConnection, runMigrations } from "@neurochess/database";
import { TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";

import { testDatabaseUrl } from "../../../../test/database.js";
import { withEmptyDatabase } from "../../../../test/empty-database.js";

import { repetitions, summary } from "./backend-metrics.js";

interface Statement {
  name: string;
  text: string;
  values: unknown[];
}

interface Explain {
  Plan: { "Actual Rows": number; "WAL Bytes": number };
  "Execution Time": number;
  Triggers: { "Constraint Name": string; Time: number; Calls: number }[];
}

async function workload(connection: DatabaseConnection, client: PoolClient) {
  const {
    rows: [ids],
  } = await client.query<{ player: string; owner: string; game: string }>(
    "select pg_temp.fixture('user', 1) player, pg_temp.fixture('user', 10001) owner, pg_temp.fixture('solo', 1) game",
  );
  assert(ids);
  const statements: Statement[] = [];
  let name = "";
  // Observe only this synthetic database. Reuse the repository's parameterized statements
  // so the benchmark follows changes in projections, predicates and cursor handling.
  const db = drizzle<DatabaseConnection["db"]["_"]["fullSchema"], PoolClient>(client, {
    logger: {
      logQuery(text, values) {
        if (!/^(begin|commit|rollback|savepoint|release)\b/i.test(text)) {
          statements.push({ name, text, values });
        }
      },
    },
  });
  await assert.rejects(
    db.transaction(async (tx) => {
      // Use savepoints for repository transactions so the capture pass rolls back as a unit.
      db.transaction = tx.transaction.bind(tx);
      const repository = createGameRepository({ ...connection, db });
      name = "history";
      const page = await repository.read((reader) => reader.findAccountHistory(ids.player, 21));
      assert.equal(page.length, 21);
      const cursor = page[19]!;
      name = "history-next";
      const next = await repository.read((reader) =>
        reader.findAccountHistory(ids.player, 21, {
          gameId: cursor.id,
          finishedAt: cursor.finishedAt,
        }),
      );
      assert.equal(next[0]?.id, page[20]?.id);
      name = "controllers";
      const expired = await repository.expiredAiControllers();
      assert.equal(expired.length, 38);
      name = "controllers-next";
      assert.deepEqual(await repository.expiredAiControllers(expired[19]), expired.slice(20));
      name = "attempts";
      await repository.read(async (reader) => {
        assert.equal((await reader.getModelInvocations(ids.game)).length, 242);
        name = "revision";
        await reader.getInvocationRevision(ids.game, 220);
      });
      name = "rooms";
      await repository.write(async (writer) => {
        await writer.lockSharedRooms();
        await writer.lockAccount(ids.owner);
        await writer.deleteAccountHistory(ids.owner);
      });
      name = "guests";
      await repository.cleanupSharedRooms();
      const { rows } = await client.query(`select count(*)::int as remaining from rooms`);
      assert.deepEqual(rows, [{ remaining: 20000 - 64 }]);
      tx.rollback();
    }),
    TransactionRollbackError,
  );
  statements.push({
    name: "consume",
    text: `update room_creation_operations op set state = 'consumed', owner_color = 'white', game_id = p.id
           from pending p where op.user_id = p.owner returning op.user_id`,
    values: [],
  });

  return statements;
}

async function measure(client: PoolClient, statements: Statement[]) {
  const samples = statements.map((): Explain[] => []);

  for (let run = 0; run <= repetitions; run++) {
    await client.query("begin");

    try {
      for (const [i, { text, values }] of statements.entries()) {
        const { rows } = await client.query<{ "QUERY PLAN": Explain[] }>(
          "explain (analyze, buffers, wal, format json) " + text,
          values,
        );
        if (run > 0) samples[i]!.push(rows[0]!["QUERY PLAN"][0]!);
      }
    } finally {
      await client.query("rollback");
    }
  }

  for (const [i, plans] of samples.entries()) {
    const time = (plan: Explain) => plan["Execution Time"];
    const representative = plans.toSorted((a, b) => time(a) - time(b))[repetitions / 2]!;
    const fk = "room_creation_operations_game_id_games_id_fk";
    const trigger = (plan: Explain) => plan.Triggers.find((t) => t["Constraint Name"] === fk);
    const name = statements[i]!.name;
    if (name === "consume") assert.equal(representative.Plan["Actual Rows"], 500);
    console.log(
      JSON.stringify({
        name,
        ms: summary(plans.map(time)),
        fkMs: trigger(representative) && summary(plans.map((plan) => trigger(plan)!.Time)),
        walBytes: summary(plans.map((plan) => plan.Plan["WAL Bytes"])),
        representative,
      }),
    );
  }
}

async function benchmark(connection: DatabaseConnection) {
  await runMigrations(connection);
  const { db } = connection;
  assert("$client" in db && db.$client instanceof Pool);
  const client = await db.$client.connect();

  try {
    await client.query(readFileSync(new URL("./sql-fixture.sql", import.meta.url), "utf8"));
    await client.query("vacuum analyze");
    const metadata = await client.query(`select current_setting('server_version') as version,
      pg_relation_size(to_regclass('room_creation_operations_game_idx')) as index_bytes`);
    console.log(JSON.stringify(metadata.rows[0]));
    const statements = await workload(connection, client);
    await measure(client, statements);
  } finally {
    client.release();
  }
}

async function main() {
  const url = new URL(testDatabaseUrl());

  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.search) {
    throw new Error("A local test database without URL options is required");
  }

  await withEmptyDatabase(benchmark);
}

main().catch((error: unknown) => {
  console.error(
    "SQL benchmark failed. Check the local test database and fixture.",
    error instanceof Error ? error.name : "unknown",
  );
  process.exitCode = 1;
});
