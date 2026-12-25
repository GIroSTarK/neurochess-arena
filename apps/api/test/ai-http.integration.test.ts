import { randomUUID } from "node:crypto";

import {
  type AiGameConfiguration,
  type GameDetails,
  gameDetailsSchema,
  gameErrorResponseSchema,
  gameInvocationsSchema,
  gamePgnResponseSchema,
  gameReplayResponseSchema,
  gameSnapshotSchema,
  gameViewSchema,
  type ModelDiscoveryResult,
  operationsSnapshotSchema,
} from "@neurochess/contracts";
import {
  aiTurnReservations,
  aiTurns,
  gameCommands,
  gameParticipants,
  games,
  gameSlots,
  modelInvocations,
  moves,
} from "@neurochess/database";
import { eq, inArray, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLoggerOptions } from "../src/logger.js";
import { createOperations } from "../src/monitoring/operations.js";

import { aiMatch, control, output, turnCommand } from "./ai-turn-helpers.js";
import {
  ApiHarness,
  claimController,
  command,
  createSandbox,
  FOOLS_MATE,
  type TestApi,
  type TestGuest,
  WEB_ORIGIN,
} from "./helpers.js";
import { createScriptedAdapter } from "./providers/scripted-adapter.js";
import { turnCatalog } from "./providers/turn-catalog.js";

const harness = new ApiHarness();
afterEach(() => harness.dispose());
const apiKey = "http-key-sentinel-not-a-real-credential";
const catalog = () => ({ ok: true, models: turnCatalog("openai") }) as const;
const configuration: AiGameConfiguration = {
  mode: "ai_vs_ai",
  seats: { white: aiMatch.seats.white, black: aiMatch.seats.white },
};

function post(api: TestApi, guest: TestGuest, url: string, payload: unknown) {
  return api.app.inject({
    method: "POST",
    url,
    payload: payload as object,
    headers: { origin: WEB_ORIGIN, cookie: guest.cookie },
  });
}
function get(api: TestApi, guest: TestGuest, url: string) {
  return api.app.inject({ method: "GET", url, headers: { cookie: guest.cookie } });
}
async function createControlledGame(api: TestApi, guest: TestGuest, config = configuration) {
  const response = await post(api, guest, "/games", config);
  expect(response.statusCode, response.body).toBe(201);
  const details = gameDetailsSchema.parse(response.json());
  await claimController(api, guest, details.snapshot, details.snapshot.gameId);
  return details;
}

async function privateTerminalReads(
  api: TestApi,
  owner: TestGuest,
  stranger: TestGuest,
  expected: GameDetails,
) {
  const { snapshot } = expected;
  const base = `/games/${snapshot.gameId}`;
  const responses = {
    replay: await get(api, owner, base + "/replay"),
    pgn: await get(api, owner, base + "/pgn"),
    invocations: await get(api, owner, base + "/invocations"),
    details: await get(api, owner, base + "/details"),
  };
  for (const [endpoint, response] of Object.entries(responses)) {
    expect(response.statusCode, `${endpoint}: ${response.body}`).toBe(200);
    expect(response.headers["cache-control"], endpoint).toBe("no-store");
    expect(response.body).not.toContain(apiKey);
    const foreign = await get(api, stranger, `${base}/${endpoint}`);
    const anonymous = await api.app.inject({ method: "GET", url: `${base}/${endpoint}` });
    for (const [denied, status, code] of [
      [foreign, 404, "NOT_FOUND"],
      [anonymous, 401, "UNAUTHORIZED"],
    ] as const) {
      expect(denied.statusCode, endpoint).toBe(status);
      expect(denied.headers["cache-control"], endpoint).toBe("no-store");
      const error = gameErrorResponseSchema.parse(denied.json());
      expect(error.code, endpoint).toBe(code);
      expect(error, endpoint).not.toHaveProperty("currentSnapshot");
      expect(denied.body).not.toContain(snapshot.fen);
      expect(denied.body).not.toContain(apiKey);
    }
    expect(anonymous.headers["set-cookie"]).toBeUndefined();
  }
  expect(gameReplayResponseSchema.parse(responses.replay.json()).snapshot).toEqual(snapshot);
  expect(gamePgnResponseSchema.parse(responses.pgn.json())).toEqual({
    gameId: snapshot.gameId,
    version: snapshot.version,
    pgn: snapshot.pgn,
  });
  const { capabilities, ...details } = gameViewSchema.parse(responses.details.json());
  expect(details).toEqual(expected);
  expect(Object.values(capabilities).every((allowed) => !allowed)).toBe(true);
  return gameInvocationsSchema.parse(responses.invocations.json());
}

describe("private terminal AI HTTP reads", () => {
  const modes: { name: string; config: AiGameConfiguration }[] = [
    { name: "AI versus AI", config: configuration },
    {
      name: "human White",
      config: {
        mode: "ai_vs_human",
        seats: { white: { type: "human" }, black: aiMatch.seats.white },
      },
    },
    {
      name: "human Black",
      config: {
        mode: "ai_vs_human",
        seats: { white: aiMatch.seats.white, black: { type: "human" } },
      },
    },
  ];
  it.each(
    modes.flatMap((mode) =>
      (["completed", "aborted"] as const).map((state) => ({ ...mode, state })),
    ),
  )(
    "keeps $name $state reads private and uncached before and after a later game occupies the slot",
    async ({ config, state }) => {
      const history = state === "completed" ? FOOLS_MATE : [];
      const aiMoves = history
        .map((move, index) => ({ move, ply: index + 1 }))
        .filter(({ ply }) => config.seats[ply % 2 ? "white" : "black"].type === "ai");
      const adapter = createScriptedAdapter({
        provider: "openai",
        models: aiMoves.map(() => catalog()),
        moves: aiMoves.map(({ move, ply }) => output(move, `Private viewer note ${ply}`)),
      });
      const api = await harness.createApi({
        aiAdapters: { openai: adapter },
        sandboxEnabled: false,
      });
      const owner = await harness.guest(api);
      const stranger = await harness.guest(api);
      let { snapshot } = await createControlledGame(api, owner, config);
      for (const move of history) {
        const response =
          config.seats[snapshot.turn].type === "human"
            ? await post(api, owner, `/games/${snapshot.gameId}/moves`, command(snapshot, move))
            : await post(api, owner, `/games/${snapshot.gameId}/ai-turn`, {
                ...turnCommand(snapshot, snapshot.gameId),
                apiKey,
              });
        expect(response.statusCode, response.body).toBe(200);
        snapshot = gameSnapshotSchema.parse(response.json());
      }
      if (state === "aborted") {
        const response = await post(
          api,
          owner,
          `/games/${snapshot.gameId}/lifecycle`,
          control(snapshot, "abort", snapshot.gameId),
        );
        expect(response.statusCode, response.body).toBe(200);
        snapshot = gameSnapshotSchema.parse(response.json());
      }
      expect(snapshot).toMatchObject({
        state,
        result: state === "completed" ? "0-1" : "*",
        terminationReason: state === "completed" ? "checkmate" : "aborted",
      });
      const expected = { snapshot, configuration: config };
      const invocations = await privateTerminalReads(api, owner, stranger, expected);
      expect(invocations).toMatchObject({ gameId: snapshot.gameId, version: snapshot.version });
      expect(invocations.turns.map((turn) => turn.acceptedMovePly)).toEqual(
        aiMoves.map(({ ply }) => ply),
      );
      for (const turn of invocations.turns) {
        expect(turn.attempts).toHaveLength(1);
        expect(turn.attempts[0]).toMatchObject({
          outcome: "accepted",
          commentary: `Private viewer note ${turn.ply}`,
        });
      }
      expect(snapshot.pgn).not.toMatch(
        /Viewer note|commentary|openai|anthropic|google|openrouter|gpt-|claude|gemini/i,
      );

      const next = await createControlledGame(api, owner, config);
      expect(next.snapshot.state).toBe("active");
      expect(next.snapshot.gameId).not.toBe(snapshot.gameId);
      const occupied = await post(api, owner, "/games", config);
      expect(occupied.statusCode).toBe(409);
      expect(occupied.json()).toHaveProperty("currentSnapshot", next.snapshot);
      expect(await privateTerminalReads(api, owner, stranger, expected)).toEqual(invocations);
      expect(adapter.discoveryCalls).toBe(aiMoves.length);
      expect(adapter.moveCalls).toBe(aiMoves.length);
    },
  );
});

describe("protected discovery and ordinary AI HTTP operations", () => {
  it("commits a legal move once even when timing and counter updates throw", async () => {
    const operations = createOperations();
    const fail = vi.fn(() => {
      throw new Error("private-monitor-canary");
    });
    operations.duration = fail;
    operations.increment = fail;
    const adapter = createScriptedAdapter({
      provider: "openai",
      models: [catalog()],
      moves: [
        ({ requestTimer }) => {
          requestTimer?.start();
          requestTimer?.stop();
          return output("e2e4");
        },
      ],
    });
    const api = await harness.createApi({ operations, aiAdapters: { openai: adapter } });
    const guest = await harness.guest(api);
    const { snapshot } = await createControlledGame(api, guest);
    const url = `/games/${snapshot.gameId}`;
    const result = await post(api, guest, url + "/ai-turn", {
      ...turnCommand(snapshot, snapshot.gameId),
      apiKey,
    });
    expect(result.statusCode).toBe(200);
    expect(result.body).not.toContain("canary");
    expect(gameSnapshotSchema.parse(result.json())).toMatchObject({
      version: snapshot.version + 1,
      moves: [{ uci: "e2e4" }],
    });
    expect(
      gameInvocationsSchema.parse((await get(api, guest, url + "/invocations")).json()),
    ).toMatchObject({
      turns: [{ attempts: [{ outcome: "accepted" }] }],
    });
    expect(adapter.moveCalls).toBe(1);
    for (const name of ["databaseLock", "gameRestore", "aiTurn", "providerRequest"]) {
      expect(fail).toHaveBeenCalledWith(name, expect.any(Number));
    }
  });

  it("recovers a lost 422 after a provider pause on the same ply, including across restart", async () => {
    const adapter = createScriptedAdapter({
      provider: "openai",
      models: [{ ok: false, error: { code: "provider_quota" } }, catalog()],
    });
    const api = await harness.createApi({ aiAdapters: { openai: adapter } });
    const guest = await harness.guest(api);
    const { snapshot } = await createControlledGame(api, guest, {
      mode: "ai_vs_human",
      seats: {
        white: { ...aiMatch.seats.white, parameters: { temperature: 3 } },
        black: { type: "human" },
      },
    });
    const { gameId } = snapshot;
    const url = "/games/" + gameId;
    const first = await post(api, guest, url + "/ai-turn", {
      ...turnCommand(snapshot, gameId),
      apiKey,
    });
    const paused = gameSnapshotSchema.parse(first.json());
    expect((await get(api, guest, url + "/invocations")).json()).toMatchObject({
      pauseReason: "provider_error",
    });
    const second = await post(api, guest, url + "/ai-turn", {
      ...turnCommand(paused, gameId),
      apiKey,
      step: true,
    });
    expect(second.statusCode).toBe(422);
    expect(second.json()).toMatchObject({ code: "AI_PARAMETERS_INVALID" });
    expect(adapter.moveCalls).toBe(0);
    await harness.close(api);

    const restarted = await harness.createApi();
    const read = () => get(restarted, guest, url + "/invocations");
    const report = await read();
    expect(report.body).not.toContain(apiKey);
    expect(gameInvocationsSchema.parse(report.json())).toMatchObject({
      gameId,
      version: 2,
      pauseReason: "invalid_parameters",
      turns: [{ attempts: [{ outcome: "provider_error" }] }],
    });
    const denied = await get(restarted, await harness.guest(restarted), url + "/invocations");
    expect(denied.statusCode).toBe(404);
    expect(denied.json()).not.toHaveProperty("pauseReason");

    const recover = async (expectedVersion: number) => {
      const result = await post(restarted, guest, url + "/lifecycle", {
        gameId,
        commandId: randomUUID(),
        action: "pause",
        expectedVersion,
      });
      expect(result.statusCode).toBe(200);
      return gameSnapshotSchema.parse(result.json());
    };
    const recovered = await recover(2);
    expect(recovered.version).toBe(3);
    expect((await read()).json()).toMatchObject({ pauseReason: "invalid_parameters" });
    await claimController(restarted, guest, recovered, gameId);
    const resumed = gameSnapshotSchema.parse(
      (
        await post(restarted, guest, url + "/lifecycle", control(recovered, "resume", gameId))
      ).json(),
    );
    expect((await read()).json()).toMatchObject({ pauseReason: null });
    const manual = gameSnapshotSchema.parse(
      (await post(restarted, guest, url + "/lifecycle", control(resumed, "pause", gameId))).json(),
    );
    expect((await read()).json()).toMatchObject({ pauseReason: "manual" });
    await restarted.database.db.delete(gameCommands).where(eq(gameCommands.gameId, gameId));
    expect((await read()).statusCode).toBe(500);
    const broken = await post(restarted, guest, url + "/lifecycle", {
      gameId,
      commandId: randomUUID(),
      action: "pause",
      expectedVersion: manual.version,
    });
    expect(broken.statusCode).toBe(500);
    expect((await get(restarted, guest, url)).json()).toEqual(manual);
  });

  it.each(["discovery", "inference"] as const)(
    "turn deadline cancels %s and commits a provider pause",
    async (stage) => {
      const entered = Promise.withResolvers<AbortSignal>();
      const waitForAbort = (signal: AbortSignal) =>
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(Object.assign(new Error(apiKey), { code: apiKey })),
            { once: true },
          );
          entered.resolve(signal);
        });
      const adapter = createScriptedAdapter({
        provider: "openai",
        models: [stage === "discovery" ? ({ signal }) => waitForAbort(signal) : catalog()],
        moves: [({ signal }) => waitForAbort(signal)],
      });
      const api = await harness.createApi({
        aiAdapters: { openai: adapter },
        providerTimeouts: { turnMs: 150 },
      });
      const guest = await harness.guest(api);
      const { snapshot } = await createControlledGame(api, guest);
      // Let the selected adapter stage start before advancing the deadline across real database I/O.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      let response;
      try {
        const pending = Promise.resolve(
          post(api, guest, `/games/${snapshot.gameId}/ai-turn`, {
            ...turnCommand(snapshot, snapshot.gameId),
            apiKey,
          }),
        );
        const signal = await Promise.race([
          entered.promise,
          pending.then(() => {
            throw new Error("Turn completed before adapter entry");
          }),
        ]);
        await vi.advanceTimersByTimeAsync(149);
        expect(signal.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(signal.aborted).toBe(true);
        response = await pending;
      } finally {
        vi.useRealTimers();
      }
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        state: "paused",
        terminationReason: null,
        moves: [],
      });
      const records = gameInvocationsSchema.parse(
        (await get(api, guest, `/games/${snapshot.gameId}/invocations`)).json(),
      );
      expect(records.turns[0]).toMatchObject({
        invalidOutputCount: 0,
        attempts: [{ error: { code: "provider_timeout" } }],
      });
      expect(adapter.moveCalls).toBe(stage === "discovery" ? 0 : 1);
      const telemetry = await api.app.inject("/internal/operations");
      expect(operationsSnapshotSchema.parse(telemetry.json()).counters).toMatchObject({
        providerTimeouts: 1,
        modelInvalid: 0,
        httpServerFailures: 0,
      });
      expect(telemetry.body).not.toContain(apiKey);
      expect(telemetry.body).not.toContain(snapshot.gameId);
    },
  );

  it("cancels a disconnected HTTP turn and persists a pause without retrying inference", async () => {
    const entered = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    const adapter = createScriptedAdapter({
      provider: "openai",
      models: [catalog()],
      moves: [
        ({ signal }) => {
          entered.resolve();
          return new Promise<never>((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(new Error(apiKey)), { once: true }),
          );
        },
      ],
    });
    const api = await harness.createApi({
      aiAdapters: { openai: adapter },
      repository: (repository) => ({
        ...repository,
        async write(action) {
          let paused = false;
          const result = await repository.write((tx) =>
            action({
              ...tx,
              async appendCommand(command) {
                await tx.appendCommand(command);
                if (command.kind === "pause") paused = true;
              },
            }),
          );
          if ((() => paused)()) finished.resolve();
          return result;
        },
      }),
    });
    const guest = await harness.guest(api);
    const { snapshot } = await createControlledGame(api, guest);
    const address = await api.app.listen({ host: "127.0.0.1", port: 0 });
    const controller = new AbortController();
    const pending = fetch(`${address}/games/${snapshot.gameId}/ai-turn`, {
      method: "POST",
      headers: { origin: WEB_ORIGIN, cookie: guest.cookie, "content-type": "application/json" },
      body: JSON.stringify({ ...turnCommand(snapshot, snapshot.gameId), apiKey }),
      signal: controller.signal,
    }).catch(() => undefined);
    await entered.promise;
    controller.abort();
    await pending;
    await finished.promise;
    const records = gameInvocationsSchema.parse(
      (await get(api, guest, `/games/${snapshot.gameId}/invocations`)).json(),
    );
    expect(records.turns[0]?.attempts[0]).toMatchObject({
      error: { code: "provider_unavailable", reason: "cancelled" },
    });
    expect((await get(api, guest, `/games/${snapshot.gameId}`)).json()).toMatchObject({
      state: "paused",
      moves: [],
    });
    expect(adapter.moveCalls).toBe(1);
  });

  it("discovers, creates and plays with fresh capabilities, persists only effective parameters, and keeps every private record credential-free", async () => {
    const logs: string[] = [];
    const changed = turnCatalog("openai");
    changed[0]!.capabilities.parameters.temperature = null;
    const adapter = createScriptedAdapter({
      provider: "openai",
      models: [catalog(), { ok: true, models: changed }, catalog()],
      moves: [
        (input) => {
          expect(input.apiKey).toBe(apiKey);
          expect(input.parameters).toEqual({});
          expect(Object.keys(input.context).sort()).toEqual([
            "color",
            "fen",
            "legalMoves",
            "pgn",
            "turn",
          ]);
          return output("e2e4", apiKey);
        },
        () => {
          throw Object.assign(new Error(apiKey), {
            name: apiKey,
            code: apiKey,
            request: { apiKey },
          });
        },
      ],
    });
    const api = await harness.createApi({
      sandboxEnabled: false,
      aiAdapters: { openai: adapter },
      logger: {
        ...createLoggerOptions("info"),
        stream: {
          write: (chunk: string) => {
            logs.push(chunk);
          },
        },
      },
    });
    const guest = await harness.guest(api);
    const discovery = await post(api, guest, "/providers/models", { provider: "openai", apiKey });
    expect(discovery.json()).toEqual(catalog());
    expect(discovery.headers["cache-control"]).toBe("no-store");
    const details = await createControlledGame(api, guest);
    expect(adapter.discoveryCalls).toBe(1);
    expect(details.configuration).toEqual(configuration);
    const command = turnCommand(details.snapshot, details.snapshot.gameId);
    const moved = await post(api, guest, `/games/${command.gameId}/ai-turn`, {
      ...command,
      apiKey,
    });
    expect(moved.statusCode, moved.body).toBe(200);
    const snapshot = gameSnapshotSchema.parse(moved.json());
    expect(snapshot.moves).toHaveLength(1);
    const duplicate = await post(api, guest, `/games/${command.gameId}/ai-turn`, {
      ...command,
      apiKey,
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toMatchObject({ code: "GAME_CONFLICT", currentSnapshot: snapshot });
    expect(adapter.discoveryCalls).toBe(2);
    expect(adapter.moveCalls).toBe(1);
    const failed = await post(api, guest, `/games/${command.gameId}/ai-turn`, {
      ...turnCommand(snapshot, snapshot.gameId),
      apiKey,
    });
    expect(failed.statusCode).toBe(200);
    expect(failed.json()).toMatchObject({ state: "paused", version: 2, terminationReason: null });
    const invocations = gameInvocationsSchema.parse(
      (await get(api, guest, `/games/${command.gameId}/invocations`)).json(),
    );
    expect(invocations.turns[0]?.attempts[0]).toMatchObject({
      effectiveParameters: {},
      outcome: "accepted",
      commentary: null,
    });
    expect(invocations.turns[1]?.attempts[0]).toMatchObject({
      outcome: "provider_error",
      error: { code: "provider_unavailable", reason: "upstream" },
    });
    expect(invocations.turns[1]?.invalidOutputCount).toBe(0);
    const restored = await get(api, guest, `/games/${command.gameId}/details`);
    const view = gameViewSchema.parse(restored.json());
    expect(view).toMatchObject({ configuration, snapshot: { state: "paused" } });
    const unfinished = await get(api, guest, "/games/unfinished");
    expect(unfinished.json()).toEqual({ game: { snapshot: view.snapshot, configuration } });
    const turns = await api.database.db
      .select()
      .from(aiTurns)
      .where(eq(aiTurns.gameId, command.gameId));
    const records = await Promise.all([
      api.database.db.select().from(games).where(eq(games.id, command.gameId)),
      api.database.db
        .select()
        .from(gameParticipants)
        .where(eq(gameParticipants.gameId, command.gameId)),
      api.database.db.select().from(moves).where(eq(moves.gameId, command.gameId)),
      api.database.db.select().from(gameCommands).where(eq(gameCommands.gameId, command.gameId)),
      api.database.db
        .select()
        .from(aiTurnReservations)
        .where(eq(aiTurnReservations.gameId, command.gameId)),
      api.database.db
        .select()
        .from(modelInvocations)
        .where(
          inArray(
            modelInvocations.turnId,
            turns.map((turn) => turn.id),
          ),
        ),
    ]);
    for (const text of [
      JSON.stringify(records),
      JSON.stringify(turns),
      JSON.stringify(invocations),
      logs.join(""),
      discovery.body,
      moved.body,
      duplicate.body,
      failed.body,
      restored.body,
      unfinished.body,
      JSON.stringify(adapter),
    ]) {
      expect(text).not.toContain(apiKey);
      expect(text).not.toContain(guest.token);
    }
  });

  it("rejects missing identities, cross-origin requests, credentials in configuration, and untrusted command context before upstream calls", async () => {
    const logs: string[] = [];
    const adapter = createScriptedAdapter({ provider: "openai" });
    const api = await harness.createApi({
      aiAdapters: { openai: adapter },
      logger: {
        ...createLoggerOptions("info"),
        stream: {
          write: (chunk: string) => {
            logs.push(chunk);
          },
        },
      },
    });
    const guest = await harness.guest(api);
    const stranger = await harness.guest(api);
    const { snapshot } = await createControlledGame(api, guest);
    const command = turnCommand(snapshot, snapshot.gameId);
    const turnUrl = `/games/${snapshot.gameId}/ai-turn`;
    const cases = [
      {
        url: "/providers/models",
        payload: { provider: "openai", apiKey },
        cookie: undefined,
        origin: WEB_ORIGIN,
        status: 401,
      },
      { url: "/games", payload: configuration, cookie: undefined, origin: WEB_ORIGIN, status: 401 },
      {
        url: turnUrl,
        payload: { ...command, apiKey },
        cookie: undefined,
        origin: WEB_ORIGIN,
        status: 401,
      },
      {
        url: turnUrl,
        payload: { ...command, apiKey },
        cookie: stranger.cookie,
        origin: WEB_ORIGIN,
        status: 404,
      },
      {
        url: "/providers/models",
        payload: { provider: "openai", apiKey },
        cookie: guest.cookie,
        origin: "https://other.test",
        status: 403,
      },
      {
        url: turnUrl,
        payload: { ...command, apiKey },
        cookie: guest.cookie,
        origin: WEB_ORIGIN + "/",
        status: 403,
      },
      {
        url: "/games",
        payload: { ...configuration, apiKey },
        cookie: guest.cookie,
        origin: WEB_ORIGIN,
        status: 400,
      },
      {
        url: turnUrl,
        payload: { ...command, apiKey, fen: apiKey },
        cookie: guest.cookie,
        origin: WEB_ORIGIN,
        status: 400,
      },
      {
        url: turnUrl,
        payload: { ...command, apiKey, gameId: randomUUID() },
        cookie: guest.cookie,
        origin: WEB_ORIGIN,
        status: 400,
      },
      {
        url: "/providers/models?apiKey=" + apiKey,
        payload: { provider: "openai", apiKey },
        cookie: guest.cookie,
        origin: WEB_ORIGIN,
        status: 400,
      },
      {
        url: turnUrl,
        payload: { ...command, apiKey: "" },
        cookie: guest.cookie,
        origin: WEB_ORIGIN,
        status: 400,
      },
      { url: turnUrl, payload: command, cookie: guest.cookie, origin: WEB_ORIGIN, status: 400 },
    ];
    for (const test of cases) {
      const response = await api.app.inject({
        method: "POST",
        url: test.url,
        payload: test.payload,
        headers: { origin: test.origin, ...(test.cookie ? { cookie: test.cookie } : {}) },
      });
      expect(response.statusCode, response.body).toBe(test.status);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).not.toContain(apiKey);
      if (!test.cookie) expect(response.headers["set-cookie"]).toBeUndefined();
    }
    for (const suffix of ["", "/details", "/invocations", "/replay", "/pgn"]) {
      expect((await get(api, stranger, `/games/${snapshot.gameId}${suffix}`)).statusCode).toBe(404);
    }
    expect(adapter.discoveryCalls).toBe(0);
    expect(adapter.moveCalls).toBe(0);
    expect(logs.join("")).not.toContain(apiKey);
  });

  it("does not share discovery between credentials, seats, or sessions", async () => {
    const keys = ["account-one-key", "account-two-key", "replacement-key"];
    const adapter = createScriptedAdapter({
      provider: "openai",
      models: keys.map((key, i) => (input) => {
        expect(input.apiKey).toBe(key);
        return { ok: true, models: [{ ...turnCatalog("openai")[0]!, id: `account-model-${i}` }] };
      }),
    });
    const api = await harness.createApi({ aiAdapters: { openai: adapter } });
    const first = await harness.guest(api);
    const second = await harness.guest(api);
    for (const [i, key] of keys.entries()) {
      const response = await post(api, i === 1 ? second : first, "/providers/models", {
        provider: "openai",
        apiKey: key,
      });
      expect(response.json()).toMatchObject({ models: [{ id: `account-model-${i}` }] });
    }
    expect(adapter.discoveryCalls).toBe(3);
  });

  it.each([
    { name: "authentication failure", discovery: { ok: false, error: { code: "provider_auth" } } },
    { name: "quota failure", discovery: { ok: false, error: { code: "provider_quota" } } },
    { name: "timeout", discovery: { ok: false, error: { code: "provider_timeout" } } },
    {
      name: "network failure",
      discovery: { ok: false, error: { code: "provider_unavailable", reason: "network" } },
    },
    { name: "empty catalog", discovery: { ok: true, models: [] } },
    {
      name: "unsupported move generation",
      discovery: {
        ok: true,
        models: [
          {
            ...turnCatalog("openai")[0]!,
            capabilities: {
              ...turnCatalog("openai")[0]!.capabilities,
              moveGeneration: "unsupported",
            },
          },
        ],
      },
    },
  ] satisfies { name: string; discovery: ModelDiscoveryResult }[])(
    "pauses on failed turn discovery: $name",
    async ({ discovery }) => {
      const adapter = createScriptedAdapter({ provider: "openai", models: [discovery] });
      const api = await harness.createApi({ aiAdapters: { openai: adapter } });
      const guest = await harness.guest(api);
      const { snapshot } = await createControlledGame(api, guest);
      const response = await post(api, guest, `/games/${snapshot.gameId}/ai-turn`, {
        ...turnCommand(snapshot, snapshot.gameId),
        apiKey,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({
        state: "paused",
        moves: [],
        terminationReason: null,
      });
      const attempts = gameInvocationsSchema.parse(
        (await get(api, guest, `/games/${snapshot.gameId}/invocations`)).json(),
      );
      expect(attempts.turns[0]).toMatchObject({
        invalidOutputCount: 0,
        attempts: [{ outcome: "provider_error", effectiveParameters: {} }],
      });
      expect(adapter.moveCalls).toBe(0);
    },
  );

  it("allows unknown generation capabilities without speculative parameters", async () => {
    const model = turnCatalog("openai")[0]!;
    const adapter = createScriptedAdapter({
      provider: "openai",
      models: [
        {
          ok: true,
          models: [
            { ...model, capabilities: { ...model.capabilities, moveGeneration: "unknown" } },
          ],
        },
      ],
      moves: [
        (input) => {
          expect(input.parameters).toEqual({});
          return output("e2e4");
        },
      ],
    });
    const api = await harness.createApi({ aiAdapters: { openai: adapter } });
    const guest = await harness.guest(api);
    const { snapshot } = await createControlledGame(api, guest);
    expect(
      (
        await post(api, guest, `/games/${snapshot.gameId}/ai-turn`, {
          ...turnCommand(snapshot, snapshot.gameId),
          apiKey,
        })
      ).statusCode,
    ).toBe(200);
    expect(adapter.moveCalls).toBe(1);
  });

  it("pauses and rejects an out-of-range setting before inference without consuming an invalid-output attempt", async () => {
    const adapter = createScriptedAdapter({ provider: "openai", models: [catalog()] });
    const api = await harness.createApi({ aiAdapters: { openai: adapter } });
    const guest = await harness.guest(api);
    const { snapshot } = await createControlledGame(api, guest, {
      mode: "ai_vs_human",
      seats: {
        white: { ...aiMatch.seats.white, parameters: { temperature: 3 } },
        black: { type: "human" },
      },
    });
    const command = turnCommand(snapshot, snapshot.gameId);
    const response = await post(api, guest, `/games/${snapshot.gameId}/ai-turn`, {
      ...command,
      apiKey,
    });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: "AI_PARAMETERS_INVALID" });
    expect((await get(api, guest, `/games/${snapshot.gameId}`)).json()).toMatchObject({
      state: "paused",
      version: 1,
    });
    expect(
      gameInvocationsSchema.parse(
        (await get(api, guest, `/games/${snapshot.gameId}/invocations`)).json(),
      ).turns[0],
    ).toMatchObject({ invalidOutputCount: 0, attempts: [] });
    expect(
      (await post(api, guest, `/games/${snapshot.gameId}/ai-turn`, { ...command, apiKey })).json(),
    ).toMatchObject({ code: "GAME_CONFLICT" });
    expect(adapter.moveCalls).toBe(0);
  });

  it("fences duplicate discovery across API instances and rejects inference after Stop during discovery", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<ModelDiscoveryResult>();
    const adapter = createScriptedAdapter({
      provider: "openai",
      models: [
        () => {
          entered.resolve();
          return release.promise;
        },
      ],
    });
    const other = createScriptedAdapter({ provider: "openai" });
    const api = await harness.createApi({ aiAdapters: { openai: adapter } });
    const second = await harness.createApi({ aiAdapters: { openai: other } });
    const guest = await harness.guest(api);
    const { snapshot } = await createControlledGame(api, guest);
    const command = turnCommand(snapshot, snapshot.gameId);
    const pending = post(api, guest, `/games/${snapshot.gameId}/ai-turn`, {
      ...command,
      apiKey,
    }).then((response) => response);
    await entered.promise;
    expect(
      (
        await post(second, guest, `/games/${snapshot.gameId}/ai-turn`, { ...command, apiKey })
      ).json(),
    ).toMatchObject({ code: "AI_TURN_IN_PROGRESS" });
    expect(other.discoveryCalls).toBe(0);
    const stopped = await post(
      second,
      guest,
      `/games/${snapshot.gameId}/lifecycle`,
      control(snapshot, "abort", snapshot.gameId),
    );
    expect(stopped.statusCode).toBe(200);
    release.resolve(catalog());
    expect((await pending).json()).toMatchObject({
      code: "GAME_CONFLICT",
      currentSnapshot: { state: "aborted" },
    });
    expect(adapter.moveCalls).toBe(0);
  });

  it("rejects crossed guest slots on discovery and creation without exposing either position", async () => {
    const api = await harness.createApi();
    const guest = await harness.guest(api);
    const sandbox = await createSandbox(api, guest);
    const { snapshot: ordinary } = await createControlledGame(api, guest);
    await api.database.db
      .update(gameSlots)
      .set({
        gameId: sql`case when ${gameSlots.scope} = 'sandbox' then ${ordinary.gameId}::uuid else ${sandbox.gameId}::uuid end`,
      })
      .where(eq(gameSlots.guestSessionId, guest.id));

    const restarted = await harness.createApi();
    for (const response of [
      await get(restarted, guest, "/games/unfinished"),
      await get(restarted, guest, "/sandbox/games/unfinished"),
      await post(restarted, guest, "/games", configuration),
      await post(restarted, guest, "/sandbox/games", {}),
    ]) {
      expect(response.statusCode).toBe(500);
      expect(gameErrorResponseSchema.parse(response.json()).code).toBe("INTERNAL_SERVER_ERROR");
      expect(response.body).not.toContain(ordinary.gameId);
      expect(response.body).not.toContain(sandbox.gameId);
    }
    for (const snapshot of [ordinary, sandbox]) {
      expect((await get(restarted, guest, `/games/${snapshot.gameId}`)).json()).toEqual(snapshot);
    }
  });

  it("preserves Sandbox control with separate unfinished slots and discovery for ordinary games", async () => {
    const api = await harness.createApi();
    const guest = await harness.guest(api);
    const sandbox = await createSandbox(api, guest);
    expect((await get(api, guest, "/games/unfinished")).json()).toEqual({ game: null });
    expect(
      (
        await post(api, guest, `/games/${sandbox.gameId}/ai-turn`, {
          ...turnCommand(sandbox, sandbox.gameId),
          apiKey,
        })
      ).statusCode,
    ).toBe(403);
    const game = await createControlledGame(api, guest, {
      mode: "ai_vs_human",
      seats: { white: { type: "human" }, black: aiMatch.seats.black },
    });
    expect((await get(api, guest, "/sandbox/games/unfinished")).json()).toEqual({
      snapshot: sandbox,
    });
    expect((await get(api, guest, "/games/unfinished")).json()).toEqual({ game });
    const conflict = await post(api, guest, "/games", configuration);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({
      code: "GAME_CONFLICT",
      currentSnapshot: game.snapshot,
    });
    const moved = await post(api, guest, `/games/${game.snapshot.gameId}/moves`, {
      ...command(game.snapshot, "e2e4"),
    });
    expect(moved.statusCode).toBe(200);
    const next = gameSnapshotSchema.parse(moved.json());
    expect(
      (
        await post(api, guest, `/games/${next.gameId}/moves`, {
          ...command(next, "e7e5"),
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await post(api, guest, `/games/${next.gameId}/ai-turn`, {
          ...turnCommand(next, next.gameId),
          apiKey,
        })
      ).json(),
    ).toMatchObject({ code: "AI_ADAPTER_UNAVAILABLE" });
    const sandboxConflict = await post(api, guest, "/sandbox/games", {});
    expect(sandboxConflict.statusCode).toBe(409);
    expect(sandboxConflict.json()).toMatchObject({
      code: "GAME_CONFLICT",
      currentSnapshot: sandbox,
    });
    expect((await get(api, guest, `/games/${sandbox.gameId}`)).json()).toEqual(sandbox);
  });
});
