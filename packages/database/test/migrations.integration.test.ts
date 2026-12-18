import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import { withEmptyDatabase } from "../../../test/empty-database.js";
import journal from "../drizzle/meta/_journal.json" with { type: "json" };
import { type DatabaseConnection, runMigrations } from "../src/index.js";

async function applied(connection: DatabaseConnection) {
  const { rows } = await connection.db.execute<{
    id: number;
    hash: string;
    timestamp: string;
    xid: string;
  }>(
    sql`select id, hash, created_at as timestamp, xmin::text as xid from drizzle.__drizzle_migrations order by id`,
  );
  return rows;
}

it("installs the full journal in one transaction and leaves it unchanged on repeat", async () => {
  await withEmptyDatabase(async (connection) => {
    await runMigrations(connection);
    const installed = await applied(connection);
    expect(installed.map(({ timestamp }) => timestamp)).toEqual(
      journal.entries.map(({ when }) => String(when)),
    );
    expect(new Set(installed.map(({ xid }) => xid)).size).toBe(1);
    await runMigrations(connection);
    expect(await applied(connection)).toEqual(installed);
  });
});

it.each(journal.entries.slice(0, -1))(
  "upgrades a populated database after $tag",
  async ({ idx }) => {
    await withEmptyDatabase(async (connection) => {
      const folder = mkdtempSync(join(tmpdir(), "arena-migrations-"));
      const entries = journal.entries.slice(0, idx + 1);
      try {
        cpSync(new URL("../drizzle", import.meta.url), folder, { recursive: true });
        writeFileSync(
          join(folder, "meta", "_journal.json"),
          JSON.stringify({ ...journal, entries }),
        );
        await runMigrations(connection, folder);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
      const before = await applied(connection);
      expect(before).toHaveLength(entries.length);
      const id = randomUUID();
      const { db } = connection;
      await db.execute(
        sql`insert into "user"(id, name, email) values (${id}, '', 'upgrade@example.com')`,
      );
      await db.execute(
        sql`insert into profiles(user_id, username, username_normalized) values (${id}, 'Upgraded', 'upgraded')`,
      );
      const roomId = entries.some(({ tag }) => tag === "0004_private_rooms") ? randomUUID() : null;
      if (roomId) {
        await db.execute(sql`insert into games(id, owner_user_id, mode, state, result, termination_reason, fen, pgn)
          values (${roomId}, ${id}, 'human_vs_human', 'aborted', '*', 'aborted', 'fen', 'pgn')`);
        await db.execute(sql`insert into room_creation_operations
          (user_id, operation_id, issued_at, expires_at, state, owner_color, game_id)
          values (${id}, gen_random_uuid(), now(), now() + interval '10 minutes', 'consumed', 'white', ${roomId})`);
      }
      const read = async () =>
        (
          await db.execute(
            sql`select * from "user" u join profiles p on p.user_id = u.id where u.id = ${id}`,
          )
        ).rows;
      const records = await read();
      expect(records).toHaveLength(1);
      await runMigrations(connection);
      const upgraded = await applied(connection);
      expect(upgraded.slice(0, before.length)).toEqual(before);
      expect(upgraded).toHaveLength(journal.entries.length);
      expect(await read()).toEqual(records);
      await runMigrations(connection);
      expect(await applied(connection)).toEqual(upgraded);
      expect(await read()).toEqual(records);
      if (roomId) {
        const index = await db.execute<{ indexdef: string }>(sql`select indexdef from pg_indexes
          where schemaname = 'public' and indexname = 'room_creation_operations_game_idx'`);
        expect(index.rows[0]?.indexdef).toContain("(game_id) WHERE (game_id IS NOT NULL)");
        const operation = async () =>
          (
            await db.execute(
              sql`select state, game_id from room_creation_operations where user_id = ${id}`,
            )
          ).rows;
        expect(await operation()).toEqual([{ state: "consumed", game_id: roomId }]);
        await db.execute(sql`delete from games where id = ${roomId}`);
        expect(await operation()).toEqual([{ state: "consumed", game_id: null }]);
      }
    });
  },
);
