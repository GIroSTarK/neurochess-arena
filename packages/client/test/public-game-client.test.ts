import { describe, expect, it, vi } from "vitest";

import { activeAiCapabilities } from "../../../test/api-responses.js";
import { ApiFailure } from "../src/index.js";

import { ACCOUNT, GAME_ID, initial, OTHER_GAME_ID, testClient } from "./fixtures.js";
import { jsonResponse, requestBody, requestPath } from "./http-fixtures.js";

const signal = () => new AbortController().signal;
const details = () => ({
  configuration: {
    mode: "ai_vs_human",
    seats: {
      white: { type: "human" },
      black: { type: "ai", provider: "openai", modelId: "fixture", parameters: {} },
    },
  },
  snapshot: initial,
});
const view = () => ({
  ...details(),
  capabilities: {
    ...activeAiCapabilities,
    canMove: true,
    canRequestAiTurn: false,
    canResign: true,
  },
});

describe("public game HTTP client", () => {
  it("validates history responses and sends only account intent and a bounded cursor query", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(jsonResponse({ games: [], nextCursor: null }));
    const api = testClient({ expectedIdentity: ACCOUNT, fetch });
    const cursor = "2026-10-01T00:00:00.123456Z_" + GAME_ID;
    expect(await api.history.list({ limit: 20, cursor }, signal())).toEqual({
      games: [],
      nextCursor: null,
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(new URL(url instanceof Request ? url.url : url).searchParams.get("cursor")).toBe(cursor);
    expect(init).toMatchObject({ method: "GET", credentials: "include", cache: "no-store" });
    expect(new Headers(init?.headers).get("x-neurochess-expected-account")).toBe(ACCOUNT);
    expect(init?.body).toBeUndefined();
    fetch.mockResolvedValue(jsonResponse({ games: [], nextCursor: "unbounded" }));
    await expect(api.history.list({ limit: 20 }, signal())).rejects.toMatchObject({
      kind: "malformed",
    });
    await expect(testClient({ fetch }).history.list({ limit: 20 }, signal())).rejects.toMatchObject(
      { code: "UNAUTHORIZED" },
    );
  });
  it("reads private details and unfinished games with explicit identity headers", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(jsonResponse(view()))
      .mockResolvedValueOnce(jsonResponse({ game: details() }))
      .mockResolvedValueOnce(jsonResponse({ game: null }));
    const verify = vi.fn(async () => undefined);
    const api = testClient({ fetch, expectedIdentity: ACCOUNT, verify });
    expect(fetch).not.toHaveBeenCalled();
    await expect(api.games.getDetails(GAME_ID.toUpperCase(), signal())).resolves.toEqual(view());
    await expect(api.games.unfinished(signal())).resolves.toEqual(details());
    await expect(api.games.unfinished(signal())).resolves.toBeNull();
    expect(fetch.mock.calls.map(([url]) => requestPath(url))).toEqual([
      `/games/${GAME_ID}/details`,
      "/games/unfinished",
      "/games/unfinished",
    ]);

    for (const [, init] of fetch.mock.calls) {
      expect(init).toMatchObject({
        method: "GET",
        credentials: "include",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
      });
      expect(new Headers(init?.headers).get("x-neurochess-identity")).toBe("account");
      expect(new Headers(init?.headers).get("x-neurochess-expected-account")).toBe(ACCOUNT);
      expect(init?.body).toBeUndefined();
    }

    expect(verify).toHaveBeenCalledTimes(6);
  });

  it("keeps guest discovery read-only and refuses account history operations locally", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(jsonResponse({ game: null }));
    const api = testClient({ fetch });
    await expect(api.games.unfinished(signal())).resolves.toBeNull();
    expect(requestPath(fetch.mock.calls[0]![0])).toBe("/games/unfinished");
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("x-neurochess-identity")).toBe(
      "guest",
    );
    const denied = { kind: "local", code: "UNAUTHORIZED" };
    await expect(api.history.list({ limit: 20 }, signal())).rejects.toMatchObject(denied);
    await expect(api.history.deleteGame(GAME_ID, signal())).rejects.toMatchObject(denied);
    await expect(api.history.clear(signal())).rejects.toMatchObject(denied);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("validates deletion acknowledgements and sends confirmed POST bodies without retries", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(async () => jsonResponse({ status: "deleted" }));
    const api = testClient({ fetch, expectedIdentity: ACCOUNT });
    await expect(api.history.deleteGame(GAME_ID.toUpperCase(), signal())).resolves.toEqual({
      status: "deleted",
    });
    await expect(api.history.clear(signal())).resolves.toEqual({ status: "deleted" });
    expect(fetch.mock.calls.map(([url]) => requestPath(url))).toEqual([
      `/games/${GAME_ID}/delete`,
      "/games/history/clear",
    ]);
    expect(JSON.parse(requestBody(fetch.mock.calls[0]?.[1]))).toEqual({
      gameId: GAME_ID.toUpperCase(),
      confirm: true,
    });
    expect(JSON.parse(requestBody(fetch.mock.calls[1]?.[1]))).toEqual({ confirm: true });
    expect(fetch.mock.calls.every(([, init]) => init?.method === "POST")).toBe(true);
    fetch.mockResolvedValue(jsonResponse({ status: "unknown" }));
    await expect(api.history.clear(signal())).rejects.toMatchObject({ kind: "malformed" });
    fetch.mockRejectedValue(new Error("private-canary"));
    await expect(api.history.deleteGame(GAME_ID, signal())).rejects.toMatchObject({
      kind: "network",
    });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("rejects invalid input before dispatch and foreign or inconsistent game details", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const api = testClient({ fetch, expectedIdentity: ACCOUNT });
    await expect(api.games.getDetails("private-canary", signal())).rejects.toMatchObject({
      kind: "malformed",
    });
    await expect(api.history.deleteGame("private-canary", signal())).rejects.toMatchObject({
      kind: "malformed",
    });
    await expect(
      api.history.list({ limit: 20, cursor: "private-canary" }, signal()),
    ).rejects.toMatchObject({ kind: "malformed" });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValue(
      jsonResponse({ ...view(), snapshot: { ...initial, gameId: OTHER_GAME_ID } }),
    );
    await expect(api.games.getDetails(GAME_ID, signal())).rejects.toMatchObject({
      kind: "malformed",
    });
    fetch.mockResolvedValue(jsonResponse({ game: { ...details(), configuration: null } }));
    await expect(api.games.unfinished(signal())).rejects.toMatchObject({ kind: "malformed" });
    fetch.mockResolvedValue(
      jsonResponse({ game: { ...details(), snapshot: { ...initial, turn: "black" } } }),
    );
    await expect(api.games.unfinished(signal())).rejects.toMatchObject({ kind: "malformed" });
  });

  it.each([
    ["UNAUTHORIZED", 401],
    ["PROFILE_REQUIRED", 403],
    ["NOT_FOUND", 404],
  ] as const)(
    "preserves access-loss classification for %s without retaining server prose",
    async (code, status) => {
      const lost = vi.fn();
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(
          jsonResponse({ code, requestId: "req-1", message: "private-canary" }, status),
        );
      const api = testClient({ fetch, expectedIdentity: ACCOUNT, onAccessLost: lost });
      const error: unknown = await api.games
        .getDetails(GAME_ID, signal())
        .catch((error: unknown) => error);
      expect(error).toBeInstanceOf(ApiFailure);
      expect(error).toMatchObject({ kind: "api", code, status, requestId: "req-1" });
      expect(JSON.stringify(error)).not.toContain("private-canary");
      expect(lost).toHaveBeenCalledTimes(code === "NOT_FOUND" ? 0 : 1);
    },
  );

  it.each([
    ["caller", 200],
    ["identity", 200],
    ["caller", 401],
    ["identity", 401],
  ] as const)("fences a late response after %s cancellation (HTTP %i)", async (owner, status) => {
    const caller = new AbortController();
    const lifetime = new AbortController();
    const lost = vi.fn();
    const response = Promise.withResolvers<Response>();
    const fetch = vi.fn<typeof globalThis.fetch>(() => response.promise);
    const api = testClient({
      fetch,
      expectedIdentity: ACCOUNT,
      signal: lifetime.signal,
      onAccessLost: lost,
    });
    const pending = api.games.getDetails(GAME_ID, caller.signal);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    (owner === "caller" ? caller : lifetime).abort();
    response.resolve(
      status === 200
        ? jsonResponse(view())
        : jsonResponse({ code: "UNAUTHORIZED", message: "Denied", requestId: "req-a" }, status),
    );
    await expect(pending).rejects.toMatchObject({ kind: "cancelled" });
    expect(lost).not.toHaveBeenCalled();
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await expect(api.games.getDetails(GAME_ID, caller.signal)).rejects.toMatchObject({
      kind: "cancelled",
    });
    expect(fetch).toHaveBeenCalledOnce();
  });
});
