import { type AiGameConfiguration, gameSnapshotSchema } from "@neurochess/contracts";
import { describe, expect, expectTypeOf, it, vi } from "vitest";

import {
  activeAiCapabilities,
  failures,
  initialGame,
  pausedGame,
  quotaFailure,
  quotaTelemetry,
} from "../../../test/api-responses.js";
import { matchesConfiguration } from "../src/game-validation.js";
import { ApiFailure, createClient, RequestRateLimitFailure, RoomFailure } from "../src/index.js";
import { acceptedAttempt, operationalTotals } from "../src/presentation.js";

import { requestBody } from "./http-fixtures.js";

const origin = "https://api.example.test";
const gameId = initialGame.gameId;
const account = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const controllerId = "55555555-5555-4555-8555-555555555555";
const command = { gameId, expectedVersion: 0, commandId: "44444444-4444-4444-8444-444444444444" };
const white = { type: "ai", provider: "openai", modelId: "fixture-white", parameters: {} } as const;
const configuration: AiGameConfiguration = {
  mode: "ai_vs_ai",
  seats: { white, black: { ...white, modelId: "fixture-black" } },
};
const details = { configuration, snapshot: initialGame };
const malformed = { kind: "malformed" };

function harness(expectedIdentity = "guest") {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const lifetime = new AbortController();
  const verify = vi.fn<() => Promise<void>>(async () => undefined);
  const onAccessLost = vi.fn();
  const client = createClient({
    origin,
    expectedIdentity,
    signal: lifetime.signal,
    fetch,
    verify,
    onAccessLost,
  });
  const reply = (payload: unknown, status = 200, headers?: Record<string, string>) =>
    fetch.mockResolvedValueOnce(
      Response.json(payload, { status, ...(headers ? { headers } : {}) }),
    );

  return { client, fetch, lifetime, verify, onAccessLost, reply };
}

describe("standalone client", () => {
  it("reuses only a matching invocation report from this client and falls back to full reads", async () => {
    const { client, reply, fetch } = harness();
    const header = "x-neurochess-invocation-revision";
    const revision = "a".repeat(64);
    const headers = { [header]: revision };
    const same = { gameId, version: 1, pauseReason: "provider_error", unchanged: true };
    reply(quotaTelemetry, 200, headers);
    const first = await client.games.invocations(gameId);
    reply(same, 200, headers);
    expect(await client.games.pollInvocations(gameId, first)).toBe(first);
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get(header)).toBe(revision);
    expect(first.pauseReason).toBe("provider_error");

    for (const mismatch of [
      { gameId: account },
      { version: 0 },
      { unchanged: false },
      { pauseReason: "manual" },
      { pauseReason: null },
      { pauseReason: undefined },
    ]) {
      reply({ ...same, ...mismatch }, 200, headers);
      await expect(client.games.pollInvocations(gameId, first)).rejects.toMatchObject(malformed);
    }

    reply(same, 200, { [header]: "b".repeat(64) });
    await expect(client.games.pollInvocations(gameId, first)).rejects.toMatchObject(malformed);
    const other = { gameId: account, version: 0, pauseReason: null, turns: [] };
    reply(other, 200, { [header]: revision });
    expect(await client.games.pollInvocations(other.gameId, first)).toEqual(other);
    expect(new Headers(fetch.mock.calls.at(-1)?.[1]?.headers).has(header)).toBe(false);
    reply(same, 200, headers);
    await expect(client.games.invocations(gameId)).rejects.toMatchObject(malformed);
    const replacement = harness();
    replacement.reply(quotaTelemetry, 200, { [header]: revision });
    const full = await replacement.client.games.pollInvocations(gameId, first);
    expect(new Headers(replacement.fetch.mock.calls[0]?.[1]?.headers).has(header)).toBe(false);
    expect(full).toEqual(quotaTelemetry);
    replacement.reply(quotaTelemetry, 200, { [header]: revision });
    await replacement.client.games.pollInvocations(gameId, { ...full });
    expect(new Headers(replacement.fetch.mock.calls[1]?.[1]?.headers).has(header)).toBe(false);

    for (const invalid of [{}, { [header]: "bad-revision" }]) {
      reply(quotaTelemetry, 200, invalid);
      await expect(client.games.invocations(gameId)).rejects.toMatchObject(malformed);
    }
  });
  it("rejects an unknown cost reason even when the invocation revision is valid", async () => {
    const { client, reply } = harness();
    const report = structuredClone(quotaTelemetry);
    report.turns[0]!.attempts[0]!.cost.reason = "invented";
    reply(report, 200, { "X-Neurochess-Invocation-Revision": "a".repeat(64) });
    await expect(client.games.invocations(gameId)).rejects.toMatchObject(malformed);
  });
  it("keeps the acknowledged heartbeat position or adopts the server's complete revision in one request", async () => {
    const { client, reply, fetch } = harness();
    const current = gameSnapshotSchema.parse(initialGame);
    const beat = () => client.games.heartbeat(current, controllerId);
    const acknowledgement = { gameId, version: current.version, state: current.state };
    reply(acknowledgement);
    expect(await beat()).toBe(current);
    expect(JSON.parse(requestBody(fetch.mock.calls[0]?.[1]))).toEqual({
      action: "heartbeat",
      gameId,
      controllerId,
      knownVersion: current.version,
    });
    reply(pausedGame);
    expect(await beat()).toEqual(pausedGame);
    reply(initialGame);
    await expect(beat()).rejects.toMatchObject(malformed);
    expect(fetch).toHaveBeenCalledTimes(3);

    for (const invalid of [
      { gameId: account },
      { version: 1 },
      { state: "paused" },
      { unexpected: 1 },
    ]) {
      reply({ ...acknowledgement, ...invalid });
      await expect(beat()).rejects.toMatchObject(malformed);
    }

    reply(acknowledgement);
    await expect(
      client.games.controller({ gameId, controllerId, action: "acquire", expectedVersion: 0 }),
    ).rejects.toMatchObject(malformed);
  });

  for (const Failure of [ApiFailure, RoomFailure]) {
    it("accepts named conflict details for " + Failure.name, () => {
      const currentSnapshot = gameSnapshotSchema.parse(pausedGame);
      const metadata = { status: 409, requestId: "req-17" };
      const error = new Failure("api", "GAME_CONFLICT", { metadata, currentSnapshot });
      expect(error).toMatchObject({ ...metadata, code: "GAME_CONFLICT", currentSnapshot });
      expect(
        new Failure("api", "NOT_FOUND", { metadata: { status: 404, requestId: "private-canary" } }),
      ).toMatchObject({
        status: 404,
        requestId: undefined,
        currentSnapshot: undefined,
      });
    });
  }

  it("checks both AI seats and their parameters independently of key order", async () => {
    const { client, reply } = harness();
    const parameters = { temperature: 0, reasoningEffort: "low", maxOutputTokens: 1024 };
    const request: AiGameConfiguration = {
      mode: "ai_vs_ai",
      seats: { white: { ...white, parameters }, black: configuration.seats.black },
    };
    const reordered: AiGameConfiguration = {
      seats: {
        black: request.seats.black,
        white: {
          parameters: { maxOutputTokens: 1024, reasoningEffort: "low", temperature: 0 },
          modelId: white.modelId,
          provider: white.provider,
          type: white.type,
        },
      },
      mode: request.mode,
    };
    // Compare before parsing too, since schema parsing can reorder fields.
    expect(matchesConfiguration(reordered, request)).toBe(true);
    reply({ ...details, configuration: reordered }, 201);
    expect((await client.games.create(request)).configuration).toEqual(request);

    for (const seats of [
      { white: request.seats.black, black: request.seats.white },
      { ...request.seats, black: { ...request.seats.black, provider: "anthropic" } },
      {
        ...request.seats,
        white: { ...white, parameters: { ...parameters, maxOutputTokens: 512 } },
      },
      {
        ...request.seats,
        white: { ...white, parameters: { reasoningEffort: "low", maxOutputTokens: 1024 } },
      },
    ]) {
      reply({ ...details, configuration: { mode: request.mode, seats } }, 201);
      await expect(client.games.create(request)).rejects.toMatchObject(malformed);
    }
  });
  it("requires a safe API origin and an explicit observed identity", () => {
    const options = { origin, expectedIdentity: account, signal: new AbortController().signal };

    for (const invalid of [
      { origin: "http://example.test" },
      { origin: origin + "/path" },
      { expectedIdentity: "private-canary" },
    ]) {
      expect(() => createClient({ ...options, ...invalid })).toThrow(ApiFailure);
    }
  });

  it("keeps entry read-only and rejects account operations locally for a guest", async () => {
    const { client, fetch, reply } = harness();
    reply(null);
    reply(failures.unauthorized, 401);
    await expect(client.auth.session()).resolves.toBeNull();
    await expect(client.games.unfinished()).rejects.toMatchObject({ status: 401 });

    for (const operation of [
      () => client.history.list({ limit: 20 }),
      () => client.credentials.list(),
      () => client.rooms.operation(),
      () => client.profiles.get(),
      () => client.auth.deleteAccount(),
      () => client.analysis.read(gameId),
      () =>
        client.providers.discover({
          provider: "openai",
          credentialId: account,
          credentialGeneration: gameId,
        }),
      () =>
        client.games.turn(
          { ...command, controllerId },
          { credentialId: account, credentialGeneration: gameId },
        ),
    ]) {
      await expect(operation()).rejects.toMatchObject({ kind: "local" });
    }

    expect(fetch).toHaveBeenCalledTimes(2);
    reply({ status: "ready" });
    await client.auth.bootstrapGuest();
    expect(fetch).toHaveBeenLastCalledWith(
      new URL("/guest-session", origin),
      expect.objectContaining({ method: "POST", body: "{}" }),
    );
  });

  it("separates auth observation from verified profile, credential and account writes", async () => {
    const { client, fetch, reply, verify } = harness(account.toUpperCase());
    reply({
      user: { id: account, email: "one@example.test", emailVerified: true },
      session: { generation: "a".repeat(64), expiresAt: "2027-01-01T00:00:00Z" },
    });
    expect((await client.auth.session())?.user.id).toBe(account);
    expect(verify).not.toHaveBeenCalled();
    reply({ username: "Player", completed: true, avatar: { source: "initials", initials: "PL" } });
    await client.profiles.onboard({ username: "Player" });
    expect(verify).toHaveBeenCalledTimes(2);
    reply({ status: "deleted" });
    await client.credentials.revoke({ credentialId: controllerId, credentialGeneration: gameId });
    reply({ status: "deleted" });
    await client.history.clear();
    reply({ success: true });
    await client.auth.signOut();

    for (const [, init] of fetch.mock.calls.slice(1)) {
      expect(new Headers(init?.headers).get("x-neurochess-expected-account")).toBe(account);
      expect(init).toMatchObject({
        credentials: "include",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
      });
    }
  });

  it("validates Start, lease and turn responses and exposes provider pauses independently of rate limits", async () => {
    const { client, reply, fetch } = harness();
    const source = { apiKey: "fixture-only" };
    reply(quotaFailure);
    await expect(client.providers.discover({ provider: "openai", ...source })).resolves.toEqual(
      quotaFailure,
    );
    reply(details, 201);
    const game = await client.games.create(configuration);
    reply(initialGame);
    await client.games.controller({
      gameId,
      controllerId,
      action: "acquire",
      expectedVersion: game.snapshot.version,
    });
    reply({ gameId, version: 0, state: "active" });
    await client.games.heartbeat(game.snapshot, controllerId);
    reply(pausedGame);
    await expect(client.games.turn({ ...command, controllerId }, source)).resolves.toEqual(
      pausedGame,
    );
    reply(quotaTelemetry, 200, {
      "X-Neurochess-Invocation-Revision": "a".repeat(64),
    });
    const report = await client.games.invocations(gameId);
    expect(report.pauseReason).toBe("provider_error");
    expect(acceptedAttempt(report, 1)).toBeUndefined();
    expect(operationalTotals(game, report)).toMatchObject({ attempts: 1, cost: { amount: null } });
    expect(
      fetch.mock.calls.map(
        ([url]) => new URL(url instanceof Request ? url.url : url.toString()).pathname,
      ),
    ).toEqual([
      "/providers/models",
      "/games",
      "/games/" + gameId + "/controller",
      "/games/" + gameId + "/controller",
      "/games/" + gameId + "/ai-turn",
      "/games/" + gameId + "/invocations",
    ]);

    for (const [url, init] of fetch.mock.calls) {
      expect(new Headers(init?.headers).get("x-neurochess-expected-account")).toBe("guest");

      if (!/models|ai-turn/.test(url instanceof Request ? url.url : url.toString())) {
        expect(init?.body ?? "").not.toContain(source.apiKey);
      }
    }
  });

  it("returns only an initial AI position on creation and allows unfinished human rooms", async () => {
    const { client, reply } = harness();
    const human = { type: "human" };
    const room = { mode: "human_vs_human", seats: { white: human, black: human } };
    reply(details, 201);
    const created = await client.games.create(configuration);
    expectTypeOf(created.configuration).toEqualTypeOf<AiGameConfiguration>();
    expectTypeOf(created.snapshot.state).toEqualTypeOf<"active">();
    expectTypeOf(created.snapshot.version).toEqualTypeOf<0>();

    for (const invalid of [
      { ...details, configuration: room },
      { ...details, snapshot: pausedGame },
      { ...details, snapshot: { ...initialGame, version: 2 } },
      { ...details, snapshot: { ...initialGame, inCheck: true } },
    ]) {
      reply(invalid, 201);
      await expect(client.games.create(configuration)).rejects.toMatchObject(malformed);
    }

    const waiting = { snapshot: pausedGame, configuration: room };
    reply({ game: waiting });
    const unfinished = await client.games.unfinished();
    expectTypeOf(unfinished!.snapshot.state).toEqualTypeOf<"active" | "paused">();
    expect(unfinished).toEqual(waiting);
  });

  it("refuses mismatched Start acknowledgements and malformed or misdirected snapshots", async () => {
    const { client, reply, fetch } = harness();
    reply(details, 200);
    reply({ ...details, configuration: null }, 201);
    await expect(client.games.create(configuration)).rejects.toMatchObject(malformed);
    await expect(client.games.create(configuration)).rejects.toMatchObject(malformed);
    reply({
      ...details,
      capabilities: activeAiCapabilities,
      snapshot: { ...initialGame, gameId: account },
    });
    await expect(client.games.getDetails(gameId)).rejects.toMatchObject(malformed);
    reply({ ...initialGame, turn: "black" });
    await expect(client.games.getSnapshot(gameId)).rejects.toMatchObject(malformed);
    reply({ ...pausedGame, version: 7 });
    await expect(client.games.lifecycle({ ...command, action: "pause" })).rejects.toMatchObject(
      malformed,
    );
    reply(pausedGame);
    await expect(client.games.lifecycle({ ...command, action: "abort" })).rejects.toMatchObject(
      malformed,
    );
    reply({ ...failures.conflict, currentSnapshot: { ...initialGame, gameId: account } }, 409);
    await expect(client.games.move({ ...command, move: "e2e4" })).rejects.toMatchObject(malformed);
    expect(fetch).toHaveBeenCalledTimes(7);
  });

  it("requires the viewer's capabilities on every details read", async () => {
    const { client, reply, fetch } = harness();
    const view = { ...details, capabilities: activeAiCapabilities };
    reply(view);
    await expect(client.games.getDetails(gameId)).resolves.toEqual(view);
    expect(new Headers(fetch.mock.calls[0]![1]?.headers).get("accept")).toBe("application/json");

    for (const invalid of [
      { ...activeAiCapabilities, controllerId },
      { ...activeAiCapabilities, canMove: 1 },
      { ...activeAiCapabilities, canStep: undefined },
      undefined,
      null,
    ]) {
      reply({ ...details, capabilities: invalid });
      await expect(client.games.getDetails(gameId)).rejects.toMatchObject(malformed);
    }
  });

  it("accepts only the acknowledged human move and reads private terminal replay and PGN", async () => {
    const { client, reply } = harness(account);
    const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const moved = {
      ...initialGame,
      fen,
      turn: "black",
      version: 1,
      moves: [{ ply: 1, uci: "e2e4", san: "e4", fen }],
      legalMoves: ["e7e5"],
      pgn: "1. e4 *",
    };
    reply(moved);
    await expect(client.games.move({ ...command, move: "d2d4" })).rejects.toMatchObject(malformed);
    reply(moved);
    await expect(client.games.move({ ...command, move: "e2e4" })).resolves.toEqual(moved);
    const terminal = {
      ...moved,
      state: "aborted",
      terminationReason: "aborted",
      version: 2,
      legalMoves: [],
    };
    reply({ snapshot: terminal, initialFen: initialGame.fen });
    expect((await client.games.replay(gameId)).snapshot).toEqual(terminal);
    reply({ gameId: account, version: 2, pgn: terminal.pgn });
    await expect(client.games.pgn(gameId)).rejects.toMatchObject(malformed);
    reply({ gameId, version: 2, pgn: terminal.pgn });
    expect((await client.games.pgn(gameId)).pgn).toBe(terminal.pgn);
  });

  it("never resubmits an uncertain paid operation or retains its input in failures", async () => {
    const { client, fetch, reply } = harness();
    const apiKey = "private-canary";
    const turn = () => client.games.turn({ ...command, controllerId }, { apiKey });
    fetch.mockRejectedValueOnce(new TypeError(apiKey));
    const failure: unknown = await turn().catch((error: unknown) => error);
    expect(failure).toMatchObject({ kind: "network" });
    expect(JSON.stringify(failure)).not.toContain(apiKey);
    expect(fetch).toHaveBeenCalledOnce();
    reply(failures.limited, 429, { "Retry-After": "15" });
    await expect(turn()).rejects.toMatchObject({ retryAfterSeconds: 15 });
    await expect(turn()).rejects.toBeInstanceOf(RequestRateLimitFailure);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("fences a conflict snapshot if verification discovers a replacement session", async () => {
    const { client, verify, lifetime, reply } = harness(account);
    verify.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => lifetime.abort());
    reply(failures.conflict, 409);
    await expect(client.games.lifecycle({ ...command, action: "pause" })).rejects.toMatchObject({
      kind: "cancelled",
      currentSnapshot: undefined,
    });
  });

  it.each(["caller", "lifetime"])(
    "discards late private data on %s cancellation",
    async (scope) => {
      const { client, fetch, lifetime } = harness(account);
      const caller = new AbortController();
      const late = Promise.withResolvers<Response>();
      fetch.mockReturnValueOnce(late.promise);
      const pending = client.history.list({ limit: 20 }, caller.signal);
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      (scope === "caller" ? caller : lifetime).abort();
      expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      late.resolve(Response.json({ games: [], nextCursor: null }));
      await expect(pending).rejects.toMatchObject({ kind: "cancelled" });
    },
  );

  it("rejects cross-account cursors, repeated history boundaries and mismatched save receipts", async () => {
    const { client, fetch, reply } = harness(account);
    await expect(
      client.analysis.read(gameId, gameId + "_" + controllerId + "_0"),
    ).rejects.toMatchObject(malformed);
    expect(fetch).not.toHaveBeenCalled();
    reply({ gameId, samples: [], nextCursor: null });
    await expect(client.analysis.read(gameId)).resolves.toMatchObject({ gameId });
    reply({ games: [], nextCursor: "2026-10-01T00:00:00.000000Z_" + gameId });
    await expect(client.history.list({ limit: 20 })).rejects.toMatchObject(malformed);
    reply(
      {
        credentialId: account,
        credentialGeneration: gameId,
        label: "Key",
        provider: "openai",
        createdAt: "2026-09-01T00:00:00Z",
        maskedSuffix: null,
      },
      201,
    );
    await expect(
      client.credentials.save({
        credentialId: controllerId,
        save: true,
        provider: "openai",
        label: "Key",
        apiKey: "fixture",
      }),
    ).rejects.toMatchObject(malformed);
  });
});
