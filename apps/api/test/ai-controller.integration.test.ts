import { randomUUID } from "node:crypto";

import { gameViewSchema } from "@neurochess/contracts";
import { aiControllers, aiTurnReservations, gameCommands, games } from "@neurochess/database";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import {
  access,
  aiMatch,
  control,
  createControlledAiGame,
  createTestGameService,
  gatedAdapter,
  humanMatch,
  output,
  turnCommand,
} from "./ai-turn-helpers.js";
import { ApiHarness, claimController, FOOLS_MATE, WEB_ORIGIN } from "./helpers.js";
import { createScriptedAdapter } from "./providers/scripted-adapter.js";

const harness = new ApiHarness();
afterEach(() => harness.dispose());

describe("database-backed AI controllers and paused single steps", () => {
  it.each([
    ["in_flight", "AI_TURN_IN_PROGRESS"],
    ["blocked", "AI_TURN_RECOVERY_REQUIRED"],
  ] as const)("rejects Resume until explicit step recovery (state: %s)", async (state, code) => {
    const api = await harness.createApi();
    const owner = await harness.guest(api);
    const { principal } = owner;
    const gate = gatedAdapter();
    const service = createTestGameService(api, { openai: gate.adapter });
    const { details, controllerId } = await createControlledAiGame(
      service,
      principal,
      aiMatch,
      randomUUID(),
    );
    const paused = await service.lifecycle(
      principal,
      control(details.snapshot, "pause", controllerId),
    );
    const { gameId } = paused;
    const readActions = async () => {
      const view = await api.app.inject({
        method: "GET",
        url: `/games/${gameId}/details`,
        headers: { cookie: owner.cookie },
      });
      expect(view.statusCode).toBe(200);
      expect(view.headers["content-type"]).toContain("application/json");

      return gameViewSchema.parse(view.json());
    };
    expect(await readActions()).toMatchObject({
      snapshot: paused,
      capabilities: { canResume: true, canStep: true, requiresRecovery: false },
    });
    const step = { ...turnCommand(paused, controllerId), step: true };
    const pending = service.aiTurn(principal, step, access());
    await gate.entered;

    if (state === "blocked") {
      await api.database.db
        .update(aiTurnReservations)
        .set({ state })
        .where(eq(aiTurnReservations.gameId, gameId));
    }

    const reservation = () => api.repository.read((reader) => reader.getAiTurnReservation(gameId));
    const before = await reservation();
    await expect(
      service.controller(principal, {
        gameId,
        controllerId,
        action: "heartbeat",
        knownVersion: paused.version,
      }),
    ).resolves.toEqual({ gameId, version: paused.version, state: "paused" });
    await expect(
      service.controller(principal, {
        gameId,
        controllerId,
        action: "acquire",
        expectedVersion: paused.version,
      }),
    ).resolves.toEqual(paused);
    expect(await readActions()).toMatchObject({
      snapshot: paused,
      capabilities: {
        canPause: true,
        canAbort: true,
        canResume: false,
        canStep: false,
        canRequestAiTurn: false,
        aiTurnInProgress: state === "in_flight",
        requiresRecovery: state === "blocked",
      },
    });
    const response = await api.app.inject({
      method: "POST",
      url: `/games/${gameId}/lifecycle`,
      headers: { origin: WEB_ORIGIN, cookie: owner.cookie },
      payload: control(paused, "resume", controllerId),
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code });
    await expect(
      service.lifecycle(principal, {
        ...control(paused, "resume", controllerId),
        commandId: step.commandId,
      }),
    ).rejects.toMatchObject({ code });
    await expect(
      service.move(principal, {
        gameId,
        expectedVersion: paused.version,
        commandId: step.commandId.toUpperCase(),
        move: "e2e4",
      }),
    ).rejects.toMatchObject({ code: "GAME_CONFLICT", currentSnapshot: paused });
    expect(await reservation()).toEqual(before);
    expect(await service.snapshot(principal, gameId)).toEqual(paused);
    await expect(
      service.aiTurn(principal, { ...step, commandId: randomUUID() }, access()),
    ).rejects.toMatchObject({ code });
    expect(gate.adapter.moveCalls).toBe(1);

    const recovered = await service.lifecycle(principal, {
      gameId,
      expectedVersion: paused.version,
      action: "pause",
      commandId: randomUUID(),
    });
    expect(await service.invocations(principal, gameId)).toMatchObject({
      version: 2,
      pauseReason: "execution_interrupted",
    });
    expect(await readActions()).toMatchObject({
      snapshot: recovered,
      capabilities: {
        canResume: true,
        canStep: true,
        requiresRecovery: false,
        aiTurnInProgress: false,
      },
    });
    await expect(
      service.lifecycle(principal, control(recovered, "resume", controllerId)),
    ).rejects.toMatchObject({ code: "AI_CONTROLLER_LOST" });
    const nextId = randomUUID();
    await claimController(api, owner, recovered, nextId);
    const resumed = await service.lifecycle(principal, control(recovered, "resume", nextId));
    expect(resumed).toMatchObject({ state: "active", version: 3 });
    const next = createScriptedAdapter({ provider: "openai", moves: [output("d2d4")] });
    const moved = await createTestGameService(api, { openai: next }).aiTurn(
      principal,
      turnCommand(resumed, nextId),
      access(),
    );
    gate.resolve(output("e2e4"));
    await expect(pending).rejects.toMatchObject({ code: "GAME_CONFLICT" });
    expect(await service.snapshot(principal, gameId)).toEqual(moved);
    expect(moved.moves).toMatchObject([{ uci: "d2d4" }]);
    expect(gate.adapter.moveCalls + next.moveCalls).toBe(2);
  });

  it("requires a live claim before inference or resume and keeps controller operations private", async () => {
    const api = await harness.createApi();
    const owner = await harness.guest(api);
    const stranger = await harness.guest(api);
    const principal = owner.principal;
    const adapter = createScriptedAdapter({ provider: "openai", moves: [output("e2e4")] });
    const gamesService = createTestGameService(api, { openai: adapter });
    const { snapshot } = await gamesService.createAi(principal, aiMatch);
    const claim = {
      gameId: snapshot.gameId,
      expectedVersion: 0,
      controllerId: randomUUID(),
      action: "acquire",
    };
    await expect(
      gamesService.aiTurn(principal, turnCommand(snapshot, snapshot.gameId), access()),
    ).rejects.toMatchObject({ code: "AI_CONTROLLER_LOST" });
    expect(adapter.moveCalls).toBe(0);
    await expect(gamesService.controller(stranger.principal, claim)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await gamesService.controller(principal, claim)).toEqual(snapshot);
    await expect(
      gamesService.controller(principal, { ...claim, controllerId: randomUUID() }),
    ).rejects.toMatchObject({ code: "AI_CONTROLLER_BUSY" });
    await expect(
      gamesService.aiTurn(principal, turnCommand(snapshot, randomUUID()), access()),
    ).rejects.toMatchObject({ code: "AI_CONTROLLER_LOST" });
    expect(adapter.moveCalls).toBe(0);
    const moved = await gamesService.aiTurn(
      principal,
      turnCommand(snapshot, claim.controllerId),
      access(),
    );
    expect(moved).toMatchObject({ version: 1, moves: [{ uci: "e2e4" }] });
    const paused = await gamesService.lifecycle(principal, {
      gameId: snapshot.gameId,
      expectedVersion: moved.version,
      commandId: randomUUID(),
      action: "pause",
    });
    await expect(
      gamesService.lifecycle(principal, control(paused, "resume", claim.controllerId)),
    ).rejects.toMatchObject({ code: "AI_CONTROLLER_LOST" });
    expect(adapter.moveCalls).toBe(1);
    expect(
      await api.database.db.$count(
        aiTurnReservations,
        eq(aiTurnReservations.gameId, snapshot.gameId),
      ),
    ).toBe(0);
  });

  it("rejects inference with an expired claim before any provider call", async () => {
    const api = await harness.createApi();
    const { principal } = await harness.guest(api);
    const adapter = createScriptedAdapter({ provider: "openai", moves: [output("e2e4")] });
    const gamesService = createTestGameService(api, { openai: adapter });
    const { snapshot } = await gamesService.createAi(principal, aiMatch);
    const controllerId = randomUUID();
    await gamesService.controller(principal, {
      gameId: snapshot.gameId,
      expectedVersion: snapshot.version,
      controllerId,
      action: "acquire",
    });
    await api.database.db
      .update(aiControllers)
      .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(aiControllers.gameId, snapshot.gameId));

    await expect(
      gamesService.aiTurn(principal, turnCommand(snapshot, controllerId), access()),
    ).rejects.toMatchObject({ code: "AI_CONTROLLER_LOST" });
    expect(adapter.moveCalls).toBe(0);
    expect(await gamesService.snapshot(principal, snapshot.gameId)).toEqual(snapshot);
    expect(
      await api.database.db.$count(
        aiTurnReservations,
        eq(aiTurnReservations.gameId, snapshot.gameId),
      ),
    ).toBe(0);
  });

  it.each([false, true])(
    "pauses absent controllers between calls after restart (unclaimed: %s); reads never pause",
    async (unclaimed) => {
      const first = await harness.createApi();
      const owner = await harness.guest(first);
      const principal = owner.principal;
      const original = createTestGameService(first);
      const { snapshot } = await original.createAi(principal, aiMatch);
      const controllerId = randomUUID();

      if (!unclaimed) {
        await original.controller(principal, {
          gameId: snapshot.gameId,
          expectedVersion: snapshot.version,
          controllerId,
          action: "acquire",
        });
      }

      const restarted = await harness.createApi();
      const restored = createTestGameService(restarted);
      await first.database.db
        .update(aiControllers)
        .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
        .where(eq(aiControllers.gameId, snapshot.gameId));
      expect(await restored.snapshot(principal, snapshot.gameId)).toEqual(snapshot);
      expect((await restored.unfinishedGame(principal)).game?.snapshot).toEqual(snapshot);
      await expect(
        restored.controller(principal, {
          gameId: snapshot.gameId,
          controllerId,
          action: "heartbeat",
          knownVersion: snapshot.version,
        }),
      ).rejects.toMatchObject({ code: "AI_CONTROLLER_LOST" });
      await Promise.all([original.expireControllers(), restored.expireControllers()]);
      expect(await restored.invocations(principal, snapshot.gameId)).toMatchObject({
        version: 1,
        pauseReason: "controller_expired",
      });
      expect(await restored.snapshot(principal, snapshot.gameId)).toMatchObject({
        state: "paused",
        version: 1,
        moves: [],
        legalMoves: [],
      });
      expect(
        await first.database.db.$count(gameCommands, eq(gameCommands.gameId, snapshot.gameId)),
      ).toBe(1);
      expect(
        await first.database.db.$count(aiControllers, eq(aiControllers.gameId, snapshot.gameId)),
      ).toBe(0);
    },
  );

  it("removes an idle expired lease without revising a manual pause", async () => {
    const api = await harness.createApi();
    const { principal } = await harness.guest(api);
    const service = createTestGameService(api);
    const { details, controllerId } = await createControlledAiGame(
      service,
      principal,
      aiMatch,
      randomUUID(),
    );
    const paused = await service.lifecycle(
      principal,
      control(details.snapshot, "pause", controllerId),
    );
    const lease = eq(aiControllers.gameId, paused.gameId);
    await api.database.db
      .update(aiControllers)
      .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
      .where(lease);
    await service.expireControllers();
    expect(await api.database.db.$count(aiControllers, lease)).toBe(0);
    expect(await service.snapshot(principal, paused.gameId)).toEqual(paused);
    expect((await service.invocations(principal, paused.gameId)).pauseReason).toBe("manual");
  });

  it("recovers active AI games with no lease", async () => {
    const api = await harness.createApi();
    const owner = await harness.guest(api);
    const principal = owner.principal;
    const gamesService = createTestGameService(api);
    const { snapshot } = await gamesService.createAi(principal, aiMatch);
    await api.database.db.delete(aiControllers).where(eq(aiControllers.gameId, snapshot.gameId));
    await gamesService.expireControllers();
    expect(await gamesService.snapshot(principal, snapshot.gameId)).toMatchObject({
      state: "paused",
      version: 1,
    });
  });

  it("preserves a replacement lease committed while the expiry sweep waits for the game lock", async () => {
    const api = await harness.createApi();
    const { principal } = await harness.guest(api);
    const adapter = createScriptedAdapter({ provider: "openai", moves: [output("e2e4")] });
    const gamesService = createTestGameService(api, { openai: adapter });
    const { snapshot } = await gamesService.createAi(principal, aiMatch);
    await api.database.db
      .update(aiControllers)
      .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(aiControllers.gameId, snapshot.gameId));
    const locking = Promise.withResolvers<void>();
    const sweeper = createTestGameService(
      api,
      { openai: adapter },
      {
        ...api.repository,
        write: (action) =>
          api.repository.write((tx) =>
            action({
              ...tx,
              lockGame: (id) => {
                if (id === snapshot.gameId) locking.resolve();

                return tx.lockGame(id);
              },
            }),
          ),
      },
    );
    const replacementId = randomUUID();
    let pending: Promise<void> | undefined;
    await api.database.db.transaction(async (tx) => {
      await tx.select().from(games).where(eq(games.id, snapshot.gameId)).for("update");
      pending = sweeper.expireControllers();
      await locking.promise;
      await tx
        .update(aiControllers)
        .set({
          controllerId: replacementId,
          expiresAt: sql`clock_timestamp() + interval '1 minute'`,
        })
        .where(eq(aiControllers.gameId, snapshot.gameId));
    });
    await pending;
    expect(await gamesService.snapshot(principal, snapshot.gameId)).toEqual(snapshot);
    expect(await api.repository.write((tx) => tx.getAiController(snapshot.gameId))).toMatchObject({
      controllerId: replacementId,
      expired: false,
    });
    expect(
      await api.database.db.$count(gameCommands, eq(gameCommands.gameId, snapshot.gameId)),
    ).toBe(0);
    expect(adapter.moveCalls).toBe(0);
  });

  it.each([false, true])(
    "fences an expired in-flight result before the sweeper runs (step: %s)",
    async (step) => {
      const api = await harness.createApi();
      const owner = await harness.guest(api);
      const principal = owner.principal;
      const gate = gatedAdapter();
      const first = createTestGameService(api, { openai: gate.adapter });
      const { details, controllerId } = await createControlledAiGame(
        first,
        principal,
        aiMatch,
        randomUUID(),
      );
      let { snapshot } = details;

      if (step) {
        snapshot = await first.lifecycle(principal, control(snapshot, "pause", controllerId));
      }

      const pending = first.aiTurn(
        principal,
        { ...turnCommand(snapshot, controllerId), step },
        access(),
      );
      const rejected = expect(pending).rejects.toMatchObject({ code: "AI_CONTROLLER_LOST" });
      await gate.entered;
      await api.database.db
        .update(aiControllers)
        .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
        .where(eq(aiControllers.gameId, snapshot.gameId));

      if (step) {
        await expect(
          first.controller(principal, {
            gameId: snapshot.gameId,
            expectedVersion: snapshot.version,
            controllerId: randomUUID(),
            action: "acquire",
          }),
        ).rejects.toMatchObject({ code: "AI_TURN_RECOVERY_REQUIRED" });
      }

      gate.resolve(output("e2e4"));
      await rejected;
      await createTestGameService(await harness.createApi()).expireControllers();
      expect(await first.snapshot(principal, snapshot.gameId)).toMatchObject({
        state: "paused",
        version: snapshot.version + 1,
        moves: [],
        legalMoves: [],
      });
      expect((await first.invocations(principal, snapshot.gameId)).turns[0]).toMatchObject({
        invalidOutputCount: 0,
        attempts: [{ outcome: "discarded" }],
      });
      expect(gate.adapter.moveCalls).toBe(1);
    },
  );

  it("renews presence independently of thinking and fences a competing tab through explicit paused recovery", async () => {
    const api = await harness.createApi();
    const other = await harness.createApi();
    const owner = await harness.guest(api);
    const principal = owner.principal;
    const gate = gatedAdapter();
    const first = createTestGameService(api, { openai: gate.adapter });
    const second = createTestGameService(other);
    const {
      details: { snapshot },
      controllerId,
    } = await createControlledAiGame(first, principal, aiMatch, randomUUID());
    const pending = first.aiTurn(principal, turnCommand(snapshot, controllerId), access());
    const rejected = expect(pending).rejects.toMatchObject({ code: "GAME_CONFLICT" });
    await gate.entered;
    expect(
      await second.controller(principal, {
        gameId: snapshot.gameId,
        controllerId,
        action: "heartbeat",
        knownVersion: snapshot.version,
      }),
    ).toEqual({ gameId: snapshot.gameId, version: snapshot.version, state: "active" });
    const recovered = await second.lifecycle(principal, {
      gameId: snapshot.gameId,
      expectedVersion: 0,
      commandId: randomUUID(),
      action: "pause",
    });
    const nextId = randomUUID();
    await second.controller(principal, {
      gameId: snapshot.gameId,
      expectedVersion: recovered.version,
      controllerId: nextId,
      action: "acquire",
    });
    await expect(
      first.controller(principal, {
        gameId: snapshot.gameId,
        controllerId,
        action: "heartbeat",
        knownVersion: snapshot.version,
      }),
    ).rejects.toMatchObject({ code: "AI_CONTROLLER_LOST" });
    gate.resolve(output("e2e4"));
    await rejected;
    expect(await first.snapshot(principal, snapshot.gameId)).toEqual(recovered);
    expect(
      (
        await api.database.db
          .select()
          .from(aiControllers)
          .where(eq(aiControllers.gameId, snapshot.gameId))
      )[0]?.controllerId,
    ).toBe(nextId);
  });

  it("steps a complete match one revision at a time, never exposing playable paused snapshots", async () => {
    const api = await harness.createApi();
    const owner = await harness.guest(api);
    const principal = owner.principal;
    const gamesService = createTestGameService(api, {
      openai: createScriptedAdapter({
        provider: "openai",
        moves: [output(FOOLS_MATE[0]!), output(FOOLS_MATE[2]!)],
      }),
      anthropic: createScriptedAdapter({
        provider: "anthropic",
        moves: [output(FOOLS_MATE[1]!), output(FOOLS_MATE[3]!)],
      }),
    });
    const { details, controllerId } = await createControlledAiGame(
      gamesService,
      principal,
      aiMatch,
      randomUUID(),
    );
    let { snapshot } = details;
    snapshot = await gamesService.lifecycle(principal, control(snapshot, "pause", controllerId));

    for (let index = 0; index < 4; index++) {
      const command = { ...turnCommand(snapshot, controllerId), step: true };
      const previous = snapshot;
      snapshot = await gamesService.aiTurn(principal, command, access());
      expect(snapshot).toMatchObject({
        state: index === 3 ? "completed" : "paused",
        version: previous.version + 1,
        legalMoves: [],
      });
      expect(snapshot.moves).toHaveLength(index + 1);
      expect(await gamesService.snapshot(principal, snapshot.gameId)).toEqual(snapshot);
      await expect(gamesService.aiTurn(principal, command, access())).rejects.toMatchObject({
        code: "GAME_CONFLICT",
        currentSnapshot: snapshot,
      });
    }

    expect(snapshot.terminationReason).toBe("checkmate");
    expect(
      await api.database.db
        .select({ version: gameCommands.version, kind: gameCommands.kind })
        .from(gameCommands)
        .where(eq(gameCommands.gameId, snapshot.gameId))
        .orderBy(gameCommands.version),
    ).toEqual([
      { version: 1, kind: "pause" },
      { version: 2, kind: "move" },
      { version: 3, kind: "move" },
      { version: 4, kind: "move" },
      { version: 5, kind: "move" },
    ]);
    expect((await gamesService.replay(principal, snapshot.gameId)).snapshot).toEqual(snapshot);
  });

  it.each(["pause", "abort", "resign"] as const)(
    "keeps %s available during a paused step and discards a late result",
    async (action) => {
      const api = await harness.createApi();
      const owner = await harness.guest(api);
      const principal = owner.principal;
      const gate = gatedAdapter();
      const gamesService = createTestGameService(api, { openai: gate.adapter });
      const {
        details: { snapshot: initial },
        controllerId,
      } = await createControlledAiGame(
        gamesService,
        principal,
        action === "resign" ? humanMatch : aiMatch,
        randomUUID(),
      );
      const paused = await gamesService.lifecycle(
        principal,
        control(initial, "pause", controllerId),
      );
      const command = { ...turnCommand(paused, controllerId), step: true };
      const pending = gamesService.aiTurn(principal, command, access());
      const rejected = expect(pending).rejects.toMatchObject({ code: "GAME_CONFLICT" });
      await gate.entered;
      expect(await gamesService.snapshot(principal, paused.gameId)).toEqual(paused);
      await expect(gamesService.aiTurn(principal, command, access())).rejects.toMatchObject({
        code: "AI_TURN_IN_PROGRESS",
      });
      const final = await gamesService.lifecycle(
        principal,
        action === "resign"
          ? {
              action,
              gameId: paused.gameId,
              expectedVersion: paused.version,
              commandId: randomUUID(),
              losingColor: "black",
            }
          : control(paused, action, controllerId),
      );
      gate.resolve(output("e2e4"));
      await rejected;
      expect(await gamesService.snapshot(principal, paused.gameId)).toEqual(final);
      expect(final.moves).toEqual([]);
      expect(await api.database.db.$count(games, eq(games.id, paused.gameId))).toBe(1);
    },
  );
});
