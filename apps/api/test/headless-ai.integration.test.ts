import { acceptedAttempt, moveCost, operationalTotals } from "@neurochess/client/presentation";
import type { GameSnapshot } from "@neurochess/contracts";
import { aiControllers } from "@neurochess/database";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { integrationDatabase } from "../../../test/database.js";
import { createOpenAiAdapter } from "../src/providers/openai.js";

import { aiMatch, control, gatedAdapter, output, turnCommand } from "./ai-turn-helpers.js";
import { acquire, ClientHarness, revision, startGame } from "./headless-client.js";
import { mockHttp } from "./providers/mock-http.js";
import { openAiCatalog, openAiResponse } from "./providers/openai-fixtures.js";
import { createScriptedAdapter } from "./providers/scripted-adapter.js";
import { withTurnCatalog } from "./providers/turn-catalog.js";

const harness = new ClientHarness();
afterEach(() => harness.dispose());

const keys = { white: { apiKey: "fixture-white-key" }, black: { apiKey: "fixture-black-key" } };
const modelId = "gpt-4.1-mini-2025-04-14";
const catalog = () => Response.json(openAiCatalog([modelId]));
function billed(move: string) {
  return Response.json({
    ...openAiResponse(JSON.stringify({ move }), {
      inputTokens: 1000,
      outputTokens: 500,
      totalTokens: 1500,
    }),
    model: modelId,
    service_tier: "default",
  });
}

describe("headless AI vs AI", () => {
  it.each(["accepted", "discarded"] as const)(
    "polls an in-flight attempt through %s and recovers missed updates",
    async (outcome) => {
      const gate = gatedAdapter();
      const api = await harness.start({ aiAdapters: { openai: withTurnCatalog(gate.adapter) } });
      const { client } = await harness.client(api);
      const { games } = client;
      const { snapshot, controllerId } = await startGame(client, aiMatch);
      const { gameId } = snapshot;
      const original = await games.invocations(gameId);
      const pending = games.turn(turnCommand(snapshot, controllerId), keys.white);
      await Promise.race([gate.entered, pending]);
      let previous: typeof original;
      try {
        previous = await games.pollInvocations(gameId, original);
        expect(previous).toMatchObject({
          version: 0,
          turns: [{ attempts: [{ outcome: "in_flight" }] }],
        });
        expect(await games.pollInvocations(gameId, previous)).toBe(previous);
        if (outcome === "discarded") {
          await games.lifecycle(control(snapshot, "pause", controllerId));
          previous = await games.pollInvocations(gameId, previous);
          expect(previous).toMatchObject({
            version: 1,
            turns: [{ attempts: [{ outcome: "interrupted" }] }],
          });
        }
      } finally {
        gate.resolve({
          ...output("e2e4"),
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        });
        if (outcome === "discarded") {
          await expect(pending).rejects.toMatchObject({ code: "GAME_CONFLICT" });
        } else await pending;
      }
      const final = await games.pollInvocations(gameId, previous);
      expect(final).toMatchObject({
        version: 1,
        turns: [{ attempts: [{ outcome, usage: { totalTokens: 15 } }] }],
      });
      const full = await games.invocations(gameId);
      expect(final).toEqual(full);
      expect(await games.pollInvocations(gameId, original)).toEqual(full);
      const latest = await games.pollInvocations(gameId, final);
      expect(latest).toBe(final);
      const details = await games.getDetails(gameId);
      expect(operationalTotals(details, latest)).toEqual(operationalTotals(details, full));
    },
  );
  it("plays consecutive seats, pauses, steps once, resumes and exports the confirmed abort", async () => {
    const white = mockHttp([
      catalog(),
      catalog(),
      billed("e2e5"),
      billed("e2e4"),
      catalog(),
      billed("g1f3"),
    ]);
    const black = createScriptedAdapter({
      provider: "anthropic",
      moves: ["e7e5", "b8c6"].map((move) => (input) => {
        if (input.apiKey !== keys.black.apiKey) throw new Error("Wrong seat source");
        return output(move);
      }),
    });
    const api = await harness.start({
      aiAdapters: {
        openai: createOpenAiAdapter(white.transport),
        anthropic: withTurnCatalog(black),
      },
    });
    const { client } = await harness.client(api);
    const { games } = client;
    const configuration = {
      ...aiMatch,
      seats: { ...aiMatch.seats, white: { ...aiMatch.seats.white, modelId } },
    };
    for (const color of ["white", "black"] as const) {
      const seat = configuration.seats[color];
      const models = await client.providers.discover({ provider: seat.provider, ...keys[color] });
      expect(models.ok && models.models.some((m) => m.id === seat.modelId)).toBe(true);
    }
    const { snapshot, controllerId } = await startGame(client, configuration);
    const { gameId } = snapshot;
    expect(snapshot).toMatchObject({
      fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      state: "active",
      turn: "white",
      moves: [],
      version: 0,
    });
    expect((await games.getDetails(gameId)).configuration).toEqual(configuration);

    const heartbeat = () => games.controller({ action: "heartbeat", gameId, controllerId });
    const deadline = async () => {
      const [lease] = await api.database.db
        .select({ expiresAt: aiControllers.expiresAt })
        .from(aiControllers)
        .where(eq(aiControllers.gameId, gameId));
      return lease!.expiresAt.getTime();
    };
    const claimedUntil = await deadline();
    const play = (current: GameSnapshot, step = false) =>
      games.turn({ ...turnCommand(current, controllerId), step }, keys[current.turn]);
    let current: GameSnapshot = snapshot;
    for (const move of ["e2e4", "e7e5"]) {
      expect(await heartbeat()).toEqual(current);
      current = await play(current);
      expect(current.moves.at(-1)?.uci).toBe(move);
    }
    expect(await deadline()).toBeGreaterThan(claimedUntil);
    expect(white.requests.filter((r) => r.method === "POST")).toHaveLength(2);
    expect(black.moveCalls).toBe(1);
    const paused = await games.lifecycle(control(current, "pause", controllerId));
    expect(await heartbeat()).toEqual(paused);
    expect(await games.heartbeat(current, controllerId)).toEqual(paused);
    expect(await games.heartbeat(paused, controllerId)).toBe(paused);
    expect((await games.invocations(gameId)).pauseReason).toBe("manual");
    const stepped = await play(paused, true);
    expect(stepped).toMatchObject({ state: "paused", version: paused.version + 1, legalMoves: [] });
    expect(stepped.moves.map((m) => m.uci)).toEqual(["e2e4", "e7e5", "g1f3"]);
    expect((await games.invocations(gameId)).pauseReason).toBe("step");
    expect(black.moveCalls).toBe(1);
    const resumed = await games.lifecycle(control(stepped, "resume", controllerId));
    expect(resumed.state).toBe("active");
    const last = await play(resumed);
    expect(last.moves.at(-1)?.uci).toBe("b8c6");
    const aborted = await games.lifecycle(control(last, "abort", controllerId));
    expect(aborted).toMatchObject({ state: "aborted", result: "*", terminationReason: "aborted" });
    expect(await games.unfinished()).toBeNull();
    expect(await games.replay(gameId)).toEqual({ initialFen: snapshot.fen, snapshot: aborted });
    expect(await games.pgn(gameId)).toEqual({ gameId, version: aborted.version, pgn: aborted.pgn });
    expect(aborted.pgn).toContain("1. e4 e5 2. Nf3 Nc6 *");

    const report = await games.invocations(gameId);
    const repeated = await games.pollInvocations(gameId, report);
    expect(repeated).toBe(report);
    expect(moveCost(repeated, 1).amount).toBe("0.002400000000");
    expect(report.turns[0]?.attempts.map((a) => a.outcome)).toEqual(["model_invalid", "accepted"]);
    expect(acceptedAttempt(report, 1)).toMatchObject({
      provider: "openai",
      modelId,
      effectiveParameters: { temperature: 0 },
      usage: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 },
    });
    expect(acceptedAttempt(report, 1)?.timing?.inferenceMs).toBeGreaterThanOrEqual(0);
    expect(report.turns[0]?.attempts[0]?.timing?.catalogMs).toBeGreaterThanOrEqual(0);
    expect(acceptedAttempt(report, 2)).toMatchObject({
      provider: "anthropic",
      modelId: "fixture-black",
      effectiveParameters: { maxOutputTokens: 100 },
    });
    expect(moveCost(report, 1).amount).toBe("0.002400000000");
    expect(operationalTotals(await games.getDetails(gameId), report)).toMatchObject({
      attempts: 5,
      missingMoves: 0,
      cost: { amount: null, knownAmount: "0.003600000000" },
    });
    expect(white.requests.map((request) => request.method)).toEqual([
      "GET",
      "GET",
      "POST",
      "POST",
      "GET",
      "POST",
    ]);
    expect(
      white.requests.every((r) => r.headers.get("authorization") === `Bearer ${keys.white.apiKey}`),
    ).toBe(true);
    expect(black.moveCalls).toBe(2);
  });

  it("waits for explicit resume after quota failure and loses only on invalid output three", async () => {
    const adapter = createScriptedAdapter({
      provider: "openai",
      moves: [
        output("e2e5"),
        {
          ok: false,
          error: { code: "provider_quota" },
          usage: null,
          durationMs: 1,
          providerRequestId: null,
        },
        output("e2e5"),
        output("e2e5"),
      ],
    });
    const api = await harness.start({ aiAdapters: { openai: withTurnCatalog(adapter) } });
    const { client } = await harness.client(api);
    const { snapshot, controllerId } = await startGame(client, aiMatch);
    const { games } = client;
    const paused = await games.turn(turnCommand(snapshot, controllerId), keys.white);
    expect(paused).toMatchObject({ state: "paused", moves: [], terminationReason: null });
    expect(await games.invocations(snapshot.gameId)).toMatchObject({
      pauseReason: "provider_error",
      turns: [
        {
          ply: 1,
          invalidOutputCount: 1,
          attempts: [
            { outcome: "model_invalid" },
            { outcome: "provider_error", error: { code: "provider_quota" } },
          ],
        },
      ],
    });
    expect(adapter.moveCalls).toBe(2);
    const resumed = await games.lifecycle(control(paused, "resume", controllerId));
    expect(adapter.moveCalls).toBe(2);
    const result = await games.turn(turnCommand(resumed, controllerId), keys.white);
    expect(result).toMatchObject({
      state: "completed",
      terminationReason: "model_technical_loss",
      result: "0-1",
      moves: [],
    });
    const { turns } = await games.invocations(snapshot.gameId);
    expect(turns).toMatchObject([{ ply: 1, invalidOutputCount: 3, acceptedMovePly: null }]);
    expect(turns[0]?.attempts.map((a) => a.outcome)).toEqual([
      "model_invalid",
      "provider_error",
      "model_invalid",
      "model_invalid",
    ]);
    expect(adapter.moveCalls).toBe(4);
  });

  it("drains in-flight inference and recovers its lost reply after restart without redispatch", async () => {
    const gate = gatedAdapter();
    const { adapter } = gate;
    const options = { aiAdapters: { openai: withTurnCatalog(adapter) } };
    const api = await harness.start(options);
    const first = await harness.client(api);
    const { snapshot, controllerId } = await startGame(first.client, aiMatch);
    const { gameId } = snapshot;
    const command = turnCommand(snapshot, controllerId);
    first.loseReply(`/games/${gameId}/ai-turn`);
    const pending = first.client.games.turn(command, keys.white);
    await Promise.race([gate.entered, pending]);
    const draining = harness.close(api);
    try {
      await expect.poll(() => api.app.server.listening).toBe(false);
    } finally {
      gate.resolve(output("e2e4"));
    }
    await expect(pending).rejects.toMatchObject({
      kind: "network",
    });
    await draining;
    first.lifetime.abort();
    expect(adapter.moveCalls).toBe(1);

    // Advance only the test lease while no API can sweep it.
    const offline = integrationDatabase();
    try {
      await offline.db
        .update(aiControllers)
        .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
        .where(eq(aiControllers.gameId, gameId));
    } finally {
      await offline.close();
    }

    const restarted = await harness.start(options);
    const { client } = await harness.client(restarted, first.session);
    const { games } = client;
    const recovered = await games.getSnapshot(gameId);
    expect(recovered).toMatchObject({ state: "paused", version: 2, moves: [{ uci: "e2e4" }] });
    expect((await games.unfinished())?.snapshot).toEqual(recovered);
    expect(await games.invocations(gameId)).toMatchObject({
      pauseReason: "controller_expired",
      turns: [{ attempts: [{ commandId: command.commandId, outcome: "accepted" }] }],
    });
    expect(adapter.moveCalls).toBe(1);
    await expect(games.turn(command, keys.white)).rejects.toMatchObject({
      status: 409,
      code: "GAME_CONFLICT",
      currentSnapshot: recovered,
    });
    const fenced = await games.lifecycle({ ...revision(recovered), action: "pause" });
    const next = await acquire(client, fenced);
    expect(next).not.toBe(controllerId);
    await games.lifecycle(control(fenced, "abort", next));
    expect(adapter.moveCalls).toBe(1);
  });
});
