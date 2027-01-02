import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import {
  expectConstraintViolation,
  type MigrationTransaction,
  withMigratedDatabase,
} from "./migration-fixture.js";

async function createAccounts(tx: MigrationTransaction) {
  const owner = randomUUID();
  const peer = randomUUID();
  await tx.execute(sql`insert into "user"(id, name, email) values
    (${owner}, '', 'owner@example.com'), (${peer}, '', 'peer@example.com')`);

  return { owner, peer };
}

async function createGames(tx: MigrationTransaction) {
  const { owner, peer } = await createAccounts(tx);
  const solo = randomUUID();
  const room = randomUUID();
  await tx.execute(sql`insert into games(id, owner_user_id, mode, state, result, termination_reason, fen, pgn)
    values (${solo}, ${owner}, 'ai_vs_ai', 'active', '*', null, 'solo-fen', 'solo-pgn'),
           (${room}, ${owner}, 'human_vs_human', 'aborted', '*', 'aborted', 'room-fen', 'room-pgn')`);
  await tx.execute(sql`insert into rooms(game_id, owner_color, state, joined_at)
    values (${room}, 'white', 'joined', clock_timestamp())`);
  await tx.execute(sql`insert into room_history_access(game_id, user_id)
    values (${room}, ${owner}), (${room}, ${peer})`);

  return { owner, peer, solo, room };
}

it("scopes credential IDs to the owner without allowing duplicate saves or cross-account deletion", async () => {
  await withMigratedDatabase(async (tx) => {
    const { owner, peer } = await createAccounts(tx);
    const id = randomUUID();
    const save = (user: string) => sql`insert into provider_credentials
      (id, user_id, provider, label, version, key_id, nonce, auth_tag, ciphertext)
      values (${id}, ${user}, 'openai', 'Fixture', 1, 'fixture', repeat('a',24), repeat('b',32), '00')`;
    await tx.execute(save(owner));
    await tx.execute(save(peer));
    await expectConstraintViolation(tx, save(owner), "23505");
    await tx.execute(sql`delete from "user" where id = ${owner}`);
    expect((await tx.execute(sql`select user_id,id from provider_credentials`)).rows).toEqual([
      { user_id: peer, id },
    ]);
  });
});

it("requires paired join receipts and one history entitlement per account and room", async () => {
  await withMigratedDatabase(async (tx) => {
    const { room, owner } = await createGames(tx);
    await expectConstraintViolation(
      tx,
      sql`insert into room_history_access(game_id,user_id) values (${room},${owner})`,
      "23505",
    );

    for (const change of [
      sql`join_command_id = gen_random_uuid()`,
      sql`joined_invitation_digest = repeat('a',64)`,
      sql`join_command_id = gen_random_uuid(), joined_invitation_digest = 'raw-code'`,
      sql`state = 'waiting', joined_at = null, join_command_id = gen_random_uuid(), joined_invitation_digest = repeat('a',64)`,
    ]) {
      await expectConstraintViolation(tx, sql`update rooms set ${change} where game_id = ${room}`);
    }

    await tx.execute(
      sql`update rooms set join_command_id = gen_random_uuid(), joined_invitation_digest = repeat('a',64) where game_id = ${room}`,
    );
    await tx.execute(sql`delete from games where id = ${room}`);
    expect((await tx.execute(sql`select * from room_history_access`)).rowCount).toBe(0);
  });
});

it("bounds private samples and cascades only the deleted game or account", async () => {
  await withMigratedDatabase(async (tx) => {
    const { owner, peer, solo, room } = await createGames(tx);
    const insert = (user: string, game: string) => sql`insert into game_analysis_samples
      (user_id,game_id,ply,fen,history_digest,profile_id,depth,duration_ms,centipawns)
      values (${user},${game},0,'initial-fen',repeat('a',64),'sf19-lite-single-v1',0,0,0)`;
    await tx.execute(insert(owner, solo));
    await tx.execute(insert(owner, room));
    await tx.execute(insert(peer, room));
    await expectConstraintViolation(tx, insert(peer, room), "23505");
    await expectConstraintViolation(tx, insert(randomUUID(), solo), "23503");
    const invalidUpdates = [
      sql`ply = -1`,
      sql`depth = 19`,
      sql`duration_ms = 3001`,
      sql`centipawns = 100001`,
      sql`centipawns = null`,
      sql`mate_winner = 'white', mate_moves = 1`,
      sql`centipawns = null, mate_winner = 'white', mate_moves = -1`,
      sql`centipawns = null, mate_winner = 'white', mate_moves = 129`,
      sql`centipawns = null, mate_winner = 'invalid', mate_moves = 1`,
      sql`fen = ${"x".repeat(129)}`,
      sql`history_digest = 'invalid'`,
      sql`profile_id = ${"x".repeat(65)}`,
    ];

    for (const change of invalidUpdates) {
      await expectConstraintViolation(
        tx,
        sql`update game_analysis_samples set ${change} where game_id = ${solo}`,
      );
    }

    await tx.execute(
      sql`update game_analysis_samples set centipawns = null, mate_winner = 'black', mate_moves = 0 where game_id = ${solo}`,
    );
    await tx.execute(sql`delete from games where id = ${solo}`);
    await tx.execute(sql`delete from "user" where id = ${peer}`);
    expect((await tx.execute(sql`select user_id,game_id from game_analysis_samples`)).rows).toEqual(
      [{ user_id: owner, game_id: room }],
    );
  });
});
