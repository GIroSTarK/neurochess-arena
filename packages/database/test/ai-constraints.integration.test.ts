import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import {
  expectConstraintViolation,
  type MigrationTransaction,
  withMigratedDatabase,
} from "./migration-fixture.js";

async function createGame(tx: MigrationTransaction) {
  const owner = randomUUID();
  const game = randomUUID();
  await tx.execute(
    sql`insert into "user"(id, name, email) values (${owner}, '', 'owner@example.com')`,
  );
  await tx.execute(sql`insert into games(id, owner_user_id, mode, state, result, fen, pgn)
    values (${game}, ${owner}, 'ai_vs_human', 'active', '*', 'fen', 'pgn')`);

  return game;
}

async function createTurn(tx: MigrationTransaction) {
  const game = await createGame(tx);
  const turn = randomUUID();
  await tx.execute(sql`insert into game_participants(game_id, color, seat_type, provider, model_id, parameters)
    values (${game}, 'white', 'ai', 'openrouter', 'vendor/model', '{}')`);
  await tx.execute(sql`insert into ai_turns(id, game_id, ply, color, attempt_count, invalid_output_count)
    values (${turn}, ${game}, 1, 'white', 2, 1)`);
  await tx.execute(sql`insert into model_invocations(turn_id, attempt_number, reservation_id, command_id,
    expected_version, provider, model_id, effective_parameters, outcome, error_code, error_reason, duration_ms, turn_elapsed_ms,
    pricing_unavailable_reason, cost_unavailable_reason)
    values (${turn}, 1, gen_random_uuid(), gen_random_uuid(), 0, 'openrouter', 'vendor/model', '{}',
      'model_invalid', 'model_invalid', 'illegal_move', 123, 123, 'routing_price_unknown', 'routing_price_unknown'),
      (${turn}, 2, gen_random_uuid(), gen_random_uuid(), 0, 'openrouter', 'vendor/model', '{}',
      'in_flight', null, null, null, null, 'routing_price_unknown', 'dispatch_unknown')`);

  return turn;
}

it("rejects missing pricing or cost provenance on insert", async () => {
  await withMigratedDatabase(async (tx) => {
    const turn = await createTurn(tx);

    for (const supplied of ["pricing_unavailable_reason", "cost_unavailable_reason"]) {
      await expectConstraintViolation(
        tx,
        sql`insert into model_invocations(turn_id, attempt_number,
        reservation_id, command_id, expected_version, provider, model_id, effective_parameters, ${sql.identifier(supplied)})
        values (${turn}, 3, gen_random_uuid(), gen_random_uuid(), 0, 'openrouter', 'vendor/model', '{}', 'routing_price_unknown')`,
      );
    }
  });
});

it("allows a step receipt on a move or recovery pause and rejects unrelated causes", async () => {
  await withMigratedDatabase(async (tx) => {
    const game = await createGame(tx);
    await tx.execute(sql`insert into game_commands(game_id, command_id, kind, version, pause_reason)
      values (${game}, gen_random_uuid(), 'move', 1, 'step'), (${game}, gen_random_uuid(), 'pause', 2, 'step')`);

    for (const [kind, reason] of [
      ["pause", null],
      ["pause", "raw diagnostic"],
      ["move", "manual"],
      ["resume", "step"],
    ]) {
      await expectConstraintViolation(
        tx,
        sql`insert into game_commands(game_id, command_id, kind, version, pause_reason)
        values (${game}, gen_random_uuid(), ${kind}, 3, ${reason})`,
      );
    }
  });
});

it("allows a single leading alias marker within the model ID limit on seats and attempts", async () => {
  await withMigratedDatabase(async (tx) => {
    await createTurn(tx);

    for (const table of ["game_participants", "model_invocations"]) {
      const update = (model: string) =>
        sql`update ${sql.identifier(table)} set model_id = ${model}`;

      for (const model of [
        "~anthropic/claude-sonnet-latest",
        "~vendor/model:free",
        "~" + "x".repeat(255),
      ]) {
        expect((await tx.execute(update(model))).rowCount).toBeGreaterThan(0);
      }

      for (const model of [
        "~",
        "~~vendor/model",
        "vendor/~model",
        "~vendor/model\n",
        "~" + "x".repeat(256),
      ]) {
        await expectConstraintViolation(tx, update(model));
      }
    }
  });
});

it("requires elapsed time only for resolved attempts and bounds HTTP measurements", async () => {
  await withMigratedDatabase(async (tx) => {
    await createTurn(tx);
    expect(
      (
        await tx.execute(
          sql`select catalog_ms, inference_ms, turn_elapsed_ms from model_invocations where attempt_number = 2`,
        )
      ).rows,
    ).toEqual([{ catalog_ms: null, inference_ms: null, turn_elapsed_ms: null }]);

    for (const change of [
      sql`turn_elapsed_ms = null`,
      sql`turn_elapsed_ms = null, inference_ms = 1`,
      sql`turn_elapsed_ms = -1`,
      sql`turn_elapsed_ms = 1, catalog_ms = 2`,
      sql`turn_elapsed_ms = 1, inference_ms = 2`,
    ]) {
      await expectConstraintViolation(
        tx,
        sql`update model_invocations set ${change} where attempt_number = 1`,
      );
    }

    await expectConstraintViolation(
      tx,
      sql`update model_invocations set turn_elapsed_ms = 1 where attempt_number = 2`,
    );
    await tx.execute(
      sql`update model_invocations set turn_elapsed_ms = 123, catalog_ms = 0, inference_ms = 123 where attempt_number = 1`,
    );
  });
});

it("requires bounded cost estimates with usage and pricing provenance", async () => {
  await withMigratedDatabase(async (tx) => {
    await createTurn(tx);
    const { rows } = await tx.execute(
      sql`select cost_amount, cost_unavailable_reason from model_invocations order by attempt_number`,
    );
    expect(rows).toEqual([
      { cost_amount: null, cost_unavailable_reason: "routing_price_unknown" },
      { cost_amount: null, cost_unavailable_reason: "dispatch_unknown" },
    ]);

    for (const change of [
      sql`cost_amount = 0`,
      sql`cost_unavailable_reason = null`,
      sql`cost_unavailable_reason = 'invented'`,
      sql`pricing_unavailable_reason = 'invented'`,
      sql`cost_currency = 'EUR'`,
      sql`pricing_version = '2026-10-11.1'`,
      sql`billing_usage = '[]'::jsonb`,
      sql`billing_usage = ${JSON.stringify({ raw: "x".repeat(2048) })}::jsonb`,
    ]) {
      await expectConstraintViolation(
        tx,
        sql`update model_invocations set ${change} where attempt_number = 1`,
      );
    }

    await expectConstraintViolation(
      tx,
      sql`update model_invocations set billing_usage = '{}'::jsonb where attempt_number = 2`,
    );
    await tx.execute(sql`update model_invocations set pricing_version = '2026-10-11.1',
      pricing_source = 'https://developers.openai.com/api/docs/models/gpt-5-mini', pricing_checked_at = '2026-10-11',
      pricing_rates = '{"inputTokens":"0.25","cachedInputTokens":"0.025","outputTokens":"2"}',
      pricing_unavailable_reason = null, billing_usage = '{"status":"reported","provider":"openai","pricingMatch":"standard","dimensions":{"inputTokens":0}}',
      cost_amount = 0, cost_unavailable_reason = null where attempt_number = 1`);

    for (const change of [
      sql`cost_amount = -1`,
      sql`cost_amount = 'NaN'::numeric`,
      sql`pricing_rates = '[]'::jsonb`,
    ]) {
      await expectConstraintViolation(
        tx,
        sql`update model_invocations set ${change} where attempt_number = 1`,
      );
    }
  });
});
