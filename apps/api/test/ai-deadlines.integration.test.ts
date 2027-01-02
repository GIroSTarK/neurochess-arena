import { randomUUID } from "node:crypto";

import {
  aiControllers,
  aiTurnReservations,
  aiTurns,
  authSessions,
  gameCommands,
  games,
  guestSessions,
  modelInvocations,
  moves,
} from "@neurochess/database";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";

import { AccountGameHarness } from "./account-game-helpers.js";
import {
  access,
  aiMatch,
  control,
  createControlledAiGame,
  createTestGameService,
  gatedAdapter,
  output,
  turnCommand,
} from "./ai-turn-helpers.js";
import { FOOLS_MATE, type TestApi } from "./helpers.js";
import { createScriptedAdapter } from "./providers/scripted-adapter.js";

const harness = new AccountGameHarness();
afterEach(() => harness.dispose());

type Transaction = Parameters<Parameters<TestApi["database"]["db"]["transaction"]>[0]>[0];

async function waitPastDeadline(tx: Transaction, statement: string, deadline: string) {
  await expect
    .poll(async () => {
      await tx.execute(sql`select pg_stat_clear_snapshot()`);
      const blocked = await tx.execute<{ waiting: boolean }>(sql`
      select exists (
        select 1 from pg_stat_activity
        where pg_backend_pid() = any(pg_blocking_pids(pid)) and query like ${statement}
      ) as waiting
    `);

      return blocked.rows[0]?.waiting;
    })
    .toBe(true);
  await expect
    .poll(
      async () => {
        const clock = await tx.execute<{ expired: boolean }>(sql`
      select clock_timestamp() >= ${deadline}::timestamptz as expired
    `);

        return clock.rows[0]?.expired;
      },
      { timeout: 4000 },
    )
    .toBe(true);
}

async function shortenLease(api: TestApi, gameId: string) {
  const [lease] = await api.database.db
    .update(aiControllers)
    .set({ expiresAt: sql`clock_timestamp() + interval '1 second'` })
    .where(eq(aiControllers.gameId, gameId))
    .returning({ deadline: sql<string>`${aiControllers.expiresAt}::text` });

  return lease!.deadline;
}

it.each([
  ["lease", false],
  ["lease", true],
  ["guest", false],
  ["account", true],
  ["renewed", true],
] as const)("checks %s expiry after the final move link waits (mate: %s)", async (expiry, mate) => {
  const api = await harness.createAuthenticatedApi({
    repository: (repository) => ({ ...repository, expiredAiControllers: async () => [] }),
  });
  const { principal } =
    expiry === "account" ? await harness.account(api) : await harness.guest(api);
  const service = createTestGameService(api, {
    openai: createScriptedAdapter({
      provider: "openai",
      moves: [output(FOOLS_MATE[0]!), output(FOOLS_MATE[2]!)],
    }),
    anthropic: createScriptedAdapter({ provider: "anthropic", moves: [output(FOOLS_MATE[1]!)] }),
  });
  const { details, controllerId } = await createControlledAiGame(
    service,
    principal,
    aiMatch,
    randomUUID(),
  );
  let { snapshot } = details;
  const { gameId } = snapshot;

  if (mate) {
    for (let i = 0; i < 3; i++) {
      snapshot = await service.aiTurn(principal, turnCommand(snapshot, controllerId), access());
    }
  }

  const gate = gatedAdapter(mate ? "anthropic" : "openai");
  const executor = createTestGameService(api, { [gate.adapter.provider]: gate.adapter });
  const command = turnCommand(snapshot, controllerId);
  const pending = executor.aiTurn(principal, command, access());
  await gate.entered;
  const { db } = api.database;
  await db.transaction(async (tx) => {
    await tx
      .select()
      .from(aiTurns)
      .where(and(eq(aiTurns.gameId, gameId), eq(aiTurns.ply, snapshot.moves.length + 1)))
      .for("no key update");
    let deadline: string;

    if (principal.kind === "account") {
      const [session] = await db
        .update(authSessions)
        .set({ expiresAt: sql`(clock_timestamp() at time zone 'UTC') + interval '1 second'` })
        .where(eq(authSessions.id, principal.sessionId))
        .returning({ deadline: sql<string>`(${authSessions.expiresAt} at time zone 'UTC')::text` });
      deadline = session!.deadline;
    } else if (expiry === "guest") {
      const [guest] = await db
        .update(guestSessions)
        .set({ expiresAt: sql`clock_timestamp() + interval '1 second'` })
        .where(eq(guestSessions.id, principal.guestSessionId))
        .returning({ deadline: sql<string>`${guestSessions.expiresAt}::text` });
      deadline = guest!.deadline;
    } else {
      deadline = await shortenLease(api, gameId);

      if (expiry === "renewed") {
        await service.controller(principal, {
          gameId,
          controllerId,
          action: "heartbeat",
          knownVersion: snapshot.version,
        });
      }
    }

    gate.resolve(output(mate ? FOOLS_MATE[3]! : "e2e4", "late commentary"));
    await waitPastDeadline(tx, 'update "ai_turns" set "accepted_move_ply"%', deadline);
  });

  if (expiry === "renewed") {
    await expect(pending).resolves.toMatchObject({
      state: "completed",
      terminationReason: "checkmate",
    });
    expect(await db.$count(aiControllers, eq(aiControllers.gameId, gameId))).toBe(0);

    return;
  }

  await expect(pending).rejects.toMatchObject({
    code: expiry === "lease" ? "AI_CONTROLLER_LOST" : "UNAUTHORIZED",
  });
  expect(await db.select().from(games).where(eq(games.id, gameId))).toMatchObject([
    { state: "active", version: snapshot.version, fen: snapshot.fen, pgn: snapshot.pgn },
  ]);
  expect(await db.$count(moves, eq(moves.gameId, gameId))).toBe(snapshot.moves.length);
  expect(await db.$count(gameCommands, eq(gameCommands.gameId, gameId))).toBe(snapshot.version);
  expect(await db.$count(aiControllers, eq(aiControllers.gameId, gameId))).toBe(1);
  expect(
    await db.select().from(aiTurnReservations).where(eq(aiTurnReservations.gameId, gameId)),
  ).toMatchObject([{ state: "blocked", commandId: command.commandId }]);
  expect(
    await db
      .select()
      .from(modelInvocations)
      .where(eq(modelInvocations.commandId, command.commandId)),
  ).toMatchObject([{ outcome: "discarded", commentary: null }]);
  await expect(
    executor.aiTurn(principal, turnCommand(snapshot, controllerId), access()),
  ).rejects.toMatchObject({
    code: expiry === "lease" ? "AI_CONTROLLER_LOST" : "UNAUTHORIZED",
  });
  expect(gate.adapter.moveCalls).toBe(1);
});

it.each(["changed heartbeat", "matching heartbeat", "acquire", "resume"] as const)(
  "cannot revive a controller if %s waits past its lease",
  async (action) => {
    const api = await harness.createApi({
      repository: (repository) => ({ ...repository, expiredAiControllers: async () => [] }),
    });
    const { principal } = await harness.guest(api);
    const service = createTestGameService(api);
    const { details, controllerId } = await createControlledAiGame(
      service,
      principal,
      aiMatch,
      randomUUID(),
    );
    const { gameId } = details.snapshot;
    const paused =
      action === "resume"
        ? await service.lifecycle(principal, control(details.snapshot, "pause", controllerId))
        : null;
    const deadline = await shortenLease(api, gameId);
    let pending: ReturnType<typeof service.controller> | undefined;
    await api.database.db.transaction(async (tx) => {
      if (paused) {
        await tx.execute(sql`lock table ${gameCommands} in share mode`);
        pending = service.lifecycle(principal, control(paused, "resume", controllerId));
        await waitPastDeadline(tx, 'insert into "game_commands"%', deadline);

        return;
      }

      await tx.select().from(aiControllers).where(eq(aiControllers.gameId, gameId)).for("update");
      pending = service.controller(
        principal,
        action === "acquire"
          ? { action, gameId, controllerId, expectedVersion: 0 }
          : {
              action: "heartbeat",
              gameId,
              controllerId,
              knownVersion: action === "matching heartbeat" ? 0 : 1,
            },
      );
      await waitPastDeadline(tx, '%"ai_controllers"%', deadline);
    });
    await expect(pending).rejects.toMatchObject({ code: "AI_CONTROLLER_LOST" });
    expect(await api.repository.write((tx) => tx.getAiController(gameId))).toMatchObject({
      expired: true,
    });
    expect(await service.snapshot(principal, gameId)).toEqual(paused ?? details.snapshot);
  },
);
