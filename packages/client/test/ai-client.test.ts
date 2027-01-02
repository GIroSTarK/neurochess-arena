import type { AiGameConfiguration } from "@neurochess/contracts";
import { describe, expect, it, vi } from "vitest";

import { activeAiCapabilities } from "../../../test/api-responses.js";
import { ApiFailure } from "../src/index.js";

import { ACCOUNT, afterE4, GAME_ID, initial, OTHER_GAME_ID, testClient } from "./fixtures.js";
import { jsonResponse, requestBody } from "./http-fixtures.js";

const apiKey = "client-key-sentinel";
const configuration: AiGameConfiguration = {
  mode: "ai_vs_human",
  seats: {
    white: { type: "ai", provider: "openai", modelId: "dynamic-model", parameters: {} },
    black: { type: "human" },
  },
};
const command = {
  controllerId: GAME_ID,
  gameId: GAME_ID,
  expectedVersion: 0,
  commandId: "303387c5-ff88-4f4c-89ae-db748b55b04a",
};
const signal = () => new AbortController().signal;

describe("AI HTTP client", () => {
  it.each(["provider_auth", "provider_quota", "provider_timeout"])(
    "returns the normalized %s discovery error",
    async (code) => {
      const response = { ok: false, error: { code } };
      const client = testClient({ fetch: async () => Response.json(response) });
      await expect(client.providers.discover({ provider: "openai", apiKey })).resolves.toEqual(
        response,
      );
    },
  );

  it("sends only the selected saved reference for discovery and inference", async () => {
    const reference = {
      credentialId: "61111111-1111-4111-8111-111111111111",
      credentialGeneration: OTHER_GAME_ID,
    };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, models: [] }))
      .mockResolvedValueOnce(jsonResponse(afterE4));
    const api = testClient({ expectedIdentity: ACCOUNT, fetch });
    await api.providers.discover({ provider: "openai", ...reference }, signal());
    await api.games.turn(command, reference, signal());
    expect(JSON.parse(requestBody(fetch.mock.calls[0]?.[1]))).toEqual({
      provider: "openai",
      ...reference,
    });
    expect(JSON.parse(requestBody(fetch.mock.calls[1]?.[1]))).toEqual({ ...command, ...reference });
  });
  it("skips guest bootstrap for account intent and fences an obsolete response", async () => {
    const lifetime = new AbortController();
    const requested = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    const fetch = vi.fn<typeof globalThis.fetch>(() => {
      requested.resolve();

      return response.promise;
    });
    const api = testClient({
      fetch,
      expectedIdentity: ACCOUNT,
      signal: lifetime.signal,
    });
    await api.auth.bootstrapGuest(signal());
    expect(fetch).not.toHaveBeenCalled();
    const pending = api.games.unfinished(signal());
    await requested.promise;
    expect(fetch).toHaveBeenCalledOnce();
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("x-neurochess-identity")).toBe(
      "account",
    );
    lifetime.abort();
    response.resolve(jsonResponse({ game: null }));
    await expect(pending).rejects.toMatchObject({ kind: "cancelled" });
  });

  it("requires explicit bootstrap and transmits keys only in discovery and inference bodies", async () => {
    const details = { configuration, snapshot: initial };
    const calls: { url: string; body: unknown; init: RequestInit | undefined }[] = [];
    const responses = [
      jsonResponse({ status: "ready" }),
      jsonResponse({ ok: true, models: [] }),
      jsonResponse(details, 201),
      jsonResponse(afterE4),
      jsonResponse({ ...details, capabilities: { ...activeAiCapabilities, canResign: true } }),
      jsonResponse({ game: details }),
      Response.json(
        { gameId: GAME_ID, version: 0, pauseReason: null, turns: [] },
        { headers: { "X-Neurochess-Invocation-Revision": "b".repeat(64) } },
      ),
    ];
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      calls.push({
        url: url instanceof Request ? url.url : String(url),
        body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
        init,
      });

      return responses.shift()!;
    });
    const api = testClient({ fetch });
    expect(fetch).not.toHaveBeenCalled();
    await api.auth.bootstrapGuest(signal());
    await api.providers.discover({ provider: "openai", apiKey }, signal());
    await api.games.create(configuration, signal());
    await api.games.turn(command, { apiKey }, signal());
    await api.games.getDetails(GAME_ID, signal());
    await api.games.unfinished(signal());
    await api.games.invocations(GAME_ID, signal());
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
      "/guest-session",
      "/providers/models",
      "/games",
      `/games/${GAME_ID}/ai-turn`,
      `/games/${GAME_ID}/details`,
      "/games/unfinished",
      `/games/${GAME_ID}/invocations`,
    ]);
    expect(calls[1]?.body).toEqual({ provider: "openai", apiKey });
    expect(calls[2]?.body).toEqual(configuration);
    expect(calls[3]?.body).toEqual({ ...command, apiKey });

    for (const [index, call] of calls.entries()) {
      expect(call.url).not.toContain(apiKey);
      expect(new Headers(call.init?.headers).get("accept")).toBe("application/json");
      expect(call.init).toMatchObject({
        credentials: "include",
        cache: "no-store",
        redirect: "error",
      });
      if (index !== 1 && index !== 3) expect(JSON.stringify(call)).not.toContain(apiKey);
    }
  });

  it.each([
    { name: "non-local HTTP", origin: "http://api.example.test" },
    { name: "embedded credentials", origin: "https://user:password@example.test" },
    { name: "query string", origin: "https://api.example.test?apiKey=secret" },
    { name: "non-root path", origin: "https://api.example.test/path" },
  ])("rejects unsafe credential destination: $name", ({ origin }) => {
    expect(() => testClient({ origin })).toThrow(ApiFailure);
  });

  it("rejects malformed requests without retaining keys in validation errors", async () => {
    const fetch = vi.fn();
    const api = testClient({ origin: "http://localhost:3001", fetch });
    const failure: unknown = await api.games
      .turn({ ...command, commandId: apiKey }, { apiKey }, signal())
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ kind: "malformed" });
    expect(JSON.stringify(failure)).not.toContain(apiKey);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "validated server failure after turn dispatch",
      payload: { code: "INTERNAL_SERVER_ERROR", requestId: "req-1", message: apiKey },
      status: 500,
      expected: { kind: "api", status: 500, code: "INTERNAL_SERVER_ERROR" },
    },
    {
      name: "turn in progress",
      payload: { code: "AI_TURN_IN_PROGRESS", requestId: "request-1" },
      status: 409,
      expected: { code: "AI_TURN_IN_PROGRESS" },
    },
    {
      name: "unauthorized with discarded prose",
      payload: { code: "UNAUTHORIZED", requestId: "request-1", message: apiKey },
      status: 401,
      expected: { code: "UNAUTHORIZED" },
    },
    {
      name: "cancelled turn",
      payload: { code: "AI_TURN_CANCELLED", requestId: "request-1" },
      status: 409,
      expected: { code: "AI_TURN_CANCELLED" },
    },
    {
      name: "cancelled turn with unexpected message",
      payload: { code: "AI_TURN_CANCELLED", requestId: "request-1", message: apiKey },
      status: 409,
      expected: { kind: "malformed" },
    },
    {
      name: "malformed success payload",
      payload: { snapshot: apiKey },
      status: 200,
      expected: { kind: "malformed" },
    },
    {
      name: "credential as error code",
      payload: { code: apiKey },
      status: 500,
      expected: { kind: "malformed" },
    },
  ])("preserves only safe errors: $name", async ({ payload, status, expected }) => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse(payload, status));
    const api = testClient({ fetch });
    const error: unknown = await api.games
      .turn(command, { apiKey }, signal())
      .catch((error: unknown) => error);
    expect(fetch).toHaveBeenCalledOnce();
    expect(error).toMatchObject(expected);
    expect(JSON.stringify(error)).not.toContain(apiKey);
    expect(String(error)).not.toContain(apiKey);
  });

  it.each([
    { name: "accepted response", conflict: false },
    { name: "conflict response", conflict: true },
  ])("rejects another game's snapshot: $name", async ({ conflict }) => {
    const foreign = { ...initial, gameId: OTHER_GAME_ID };
    const api = testClient({
      fetch: vi.fn().mockResolvedValue(
        jsonResponse(
          conflict
            ? {
                code: "GAME_CONFLICT",
                requestId: "test",
                message: apiKey,
                currentSnapshot: foreign,
              }
            : foreign,
          conflict ? 409 : 200,
        ),
      ),
    });
    await expect(api.games.turn(command, { apiKey }, signal())).rejects.toMatchObject({
      kind: "malformed",
    });
  });

  it("uses a 190-second turn transport deadline without automatic retries", async () => {
    vi.useFakeTimers();

    try {
      let aborted = false;
      const fetch = vi.fn<typeof globalThis.fetch>(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => {
                aborted = true;
                reject(new Error(apiKey));
              },
              { once: true },
            );
          }),
      );
      const api = testClient({ fetch });
      const pending = expect(api.games.turn(command, { apiKey }, signal())).rejects.toMatchObject({
        kind: "timeout",
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(180_000);
      await pending;
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels requests when their owner ends and refuses an already-cancelled request", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error(apiKey)), { once: true });
        }),
    );
    const api = testClient({ fetch });
    const owner = new AbortController();
    const pending = api.games.turn(command, { apiKey }, owner.signal);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    owner.abort(apiKey);
    await expect(pending).rejects.toMatchObject({ kind: "cancelled" });
    await expect(api.games.turn(command, { apiKey }, owner.signal)).rejects.toMatchObject({
      kind: "cancelled",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
