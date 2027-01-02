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

async function migrateThrough(connection: DatabaseConnection, idx: number) {
  const folder = mkdtempSync(join(tmpdir(), "arena-migrations-"));
  const entries = journal.entries.slice(0, idx + 1);

  try {
    cpSync(new URL("../drizzle", import.meta.url), folder, { recursive: true });
    writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
    await runMigrations(connection, folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }

  return entries;
}

it.each(journal.entries.slice(0, -1))(
  "upgrades a populated database after $tag",
  async ({ idx, tag }) => {
    await withEmptyDatabase(async (connection) => {
      const entries = await migrateThrough(connection, idx);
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

      if (tag === "0002_games_and_moves") {
        await expect(
          db.execute(sql`insert into games(owner_user_id, state, result, fen, pgn)
            values (${id}, 'active', '*', 'fen', 'pgn')`),
        ).rejects.toMatchObject({ cause: { code: "23502", column: "mode" } });
        const game = randomUUID();
        await db.execute(sql`insert into games(id, owner_user_id, mode, state, result, fen, pgn)
          values (${game}, ${id}, 'ai_vs_ai', 'active', '*', 'fen', 'pgn')`);
        await expect(
          db.execute(sql`insert into game_commands(game_id, command_id, kind, version)
            values (${game}, gen_random_uuid(), 'pause', 1)`),
        ).rejects.toMatchObject({
          cause: { code: "23514", constraint: "game_commands_pause_reason_required" },
        });
      }

      if (tag === "0003_ai_execution") {
        const defaults = await db.execute(sql`select column_default from information_schema.columns
          where table_schema = 'public' and table_name = 'model_invocations'
          and column_name in ('pricing_unavailable_reason', 'cost_unavailable_reason')`);
        expect(defaults.rows).toEqual([{ column_default: null }, { column_default: null }]);
      }

      const hasCredentials = entries.some((entry) => entry.tag === "0001_provider_credentials");

      if (hasCredentials) {
        await db.execute(sql`insert into provider_credentials
          (id, user_id, provider, label, version, key_id, nonce, auth_tag, ciphertext)
          select gen_random_uuid(), ${id}, 'openai', 'Fixture', 1, 'fixture', repeat('a',24),
            repeat('b',32), '00' from generate_series(1, 2)`);
      }

      const roomId = entries.some(({ tag }) => tag === "0004_private_rooms") ? randomUUID() : null;

      if (roomId) {
        await db.execute(sql`insert into games(id, owner_user_id, mode, state, result, termination_reason, fen, pgn)
          values (${roomId}, ${id}, 'human_vs_human', 'aborted', '*', 'aborted', 'fen', 'pgn')`);
        await db.execute(sql`insert into room_creation_operations
          (user_id, operation_id, issued_at, expires_at, state, owner_color, game_id)
          values (${id}, gen_random_uuid(), now(), now() + interval '10 minutes', 'consumed', 'white', ${roomId})`);
      }

      const hasAttempts = entries.some((entry) => entry.tag === "0003_ai_execution");

      if (hasAttempts) {
        const game = randomUUID();
        const turn = randomUUID();
        await db.execute(sql`insert into games(id, owner_user_id, mode, state, result, fen, pgn)
          values (${game}, ${id}, 'ai_vs_ai', 'active', '*', 'fen', 'pgn')`);
        await db.execute(sql`insert into ai_turns(id, game_id, ply, color, attempt_count)
          values (${turn}, ${game}, 1, 'white', 1)`);
        await db.execute(sql`insert into model_invocations(turn_id, attempt_number, reservation_id, command_id,
          expected_version, provider, model_id, effective_parameters, outcome,
          pricing_unavailable_reason, cost_unavailable_reason)
          values (${turn}, 1, gen_random_uuid(), gen_random_uuid(), 0, 'openai', 'fixture', '{}', 'interrupted',
            'model_price_unknown', 'dispatch_unknown')`);

        if (tag === "0003_ai_execution") {
          await expect(
            db.execute(sql`update model_invocations set outcome = 'discarded', duration_ms = 1,
              cost_unavailable_reason = 'model_price_unknown' where turn_id = ${turn}`),
          ).rejects.toMatchObject({
            cause: { code: "23514", constraint: "model_invocations_outcome_timing_check" },
          });
        }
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
      const generations = async () =>
        (
          await db.execute<{ generation: string }>(
            sql`select generation from provider_credentials where user_id = ${id} order by id`,
          )
        ).rows.map((row) => row.generation);
      const saved = await generations();

      if (hasCredentials) {
        expect(saved).toHaveLength(2);
        expect(saved).not.toContain(null);
        expect(new Set(saved).size).toBe(2);
      }

      expect(await read()).toEqual(records);
      await runMigrations(connection);
      expect(await applied(connection)).toEqual(upgraded);
      expect(await generations()).toEqual(saved);
      expect(await read()).toEqual(records);

      if (hasAttempts) {
        expect(
          (
            await db.execute(
              sql`select pricing_unavailable_reason, cost_unavailable_reason, cost_amount from model_invocations`,
            )
          ).rows,
        ).toEqual([
          {
            pricing_unavailable_reason: "model_price_unknown",
            cost_unavailable_reason: "dispatch_unknown",
            cost_amount: null,
          },
        ]);
      }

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
