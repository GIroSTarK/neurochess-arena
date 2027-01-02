import { describe, expect, it, vi } from "vitest";

import { RequestRateLimitFailure } from "../src/index.js";

import { ACCOUNT, GAME_ID, testClient } from "./fixtures.js";
import { jsonResponse, requestBody } from "./http-fixtures.js";

const signal = () => new AbortController().signal;
const reference = { credentialId: GAME_ID, credentialGeneration: ACCOUNT };
const metadata = {
  ...reference,
  provider: "openai",
  label: "Arena",
  maskedSuffix: "1234",
  createdAt: "2026-10-01T00:00:00.000Z",
};

describe("credential HTTP boundary", () => {
  it("reports 429 through the shared rate limit error and respects the cooldown", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 429, headers: { "Retry-After": "30" } }));
    const api = testClient({ expectedIdentity: ACCOUNT, fetch }).credentials;
    const request = api.list(signal());
    await expect(request).rejects.toBeInstanceOf(RequestRateLimitFailure);
    await expect(request).rejects.toMatchObject({ status: 429, retryAfterSeconds: 30 });
    await expect(api.list(signal())).rejects.toBeInstanceOf(RequestRateLimitFailure);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("rejects invalid credential identifiers locally", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const api = testClient({ expectedIdentity: ACCOUNT, fetch }).credentials;
    await expect(api.revoke({ ...reference, credentialId: "invalid" }, signal())).rejects.toThrow(
      expect.objectContaining({ kind: "local", code: "CREDENTIAL_INVALID_REQUEST" }),
    );
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    { credentials: [{ ...metadata, apiKey: "private-canary" }] },
    { credentials: [{ ...metadata, ciphertext: "private-canary" }] },
    { credentials: [{ ...metadata, provider: "private-canary" }] },
  ])(
    "rejects secret-bearing or malformed metadata without exposing validation details",
    async (payload) => {
      const api = testClient({
        expectedIdentity: ACCOUNT,
        fetch: async () => jsonResponse(payload),
      }).credentials;
      const error: unknown = await api.list(signal()).catch((error: unknown) => error);
      expect(error).toMatchObject({ code: "CREDENTIAL_UNAVAILABLE" });
      expect(JSON.stringify(error)).not.toContain("private-canary");
      expect(String(error)).not.toContain("private-canary");
    },
  );
  it("uses the expected account, scoped deletion bodies and no automatic mutation retry", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(async () => jsonResponse({ status: "deleted" }));
    const api = testClient({ expectedIdentity: ACCOUNT, fetch }).credentials;
    await api.revoke(reference, signal());
    await api.clear(signal());
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(requestBody(init)) as unknown)).toEqual([
      reference,
      { confirm: true },
    ]);

    for (const [, init] of fetch.mock.calls) {
      expect(new Headers(init?.headers).get("x-neurochess-expected-account")).toBe(ACCOUNT);
      expect(init).toMatchObject({
        credentials: "include",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
      });
    }

    fetch.mockRejectedValue(new Error("private-canary"));
    await expect(api.clear(signal())).rejects.toMatchObject({ code: "CREDENTIAL_UNAVAILABLE" });
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it("starts the transport deadline after identity verification", async () => {
    vi.useFakeTimers();

    try {
      const verification = Promise.withResolvers<void>();
      const fetch = vi.fn<typeof globalThis.fetch>(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            });
          }),
      );
      const api = testClient({
        expectedIdentity: ACCOUNT,
        verify: () => verification.promise,
        fetch,
      }).credentials;
      const pending = expect(api.list(signal())).rejects.toMatchObject({
        code: "CREDENTIAL_UNAVAILABLE",
      });
      await vi.advanceTimersByTimeAsync(9_999);
      verification.resolve();
      await vi.advanceTimersByTimeAsync(0);
      const transport = fetch.mock.calls[0]?.[1]?.signal;
      expect(transport?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(transport?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(transport?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("blocks guests before dispatch and discards a late old-account list", async () => {
    const pending = Promise.withResolvers<Response>();
    const fetch = vi.fn<typeof globalThis.fetch>(() => pending.promise);
    await expect(testClient({ fetch }).credentials.list(signal())).rejects.toMatchObject({
      kind: "local",
      code: "CREDENTIAL_UNAUTHORIZED",
    });
    expect(fetch).not.toHaveBeenCalled();
    const owner = new AbortController();
    const api = testClient({ expectedIdentity: ACCOUNT, signal: owner.signal, fetch }).credentials;
    const result = api.list(signal());
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    owner.abort();
    pending.resolve(jsonResponse({ credentials: [metadata] }));
    await expect(result).rejects.toMatchObject({ code: "cancelled" });
  });
  it("invalidates identity on unauthorized metadata and discards server prose", async () => {
    const lost = vi.fn();
    const api = testClient({
      expectedIdentity: ACCOUNT,
      onAccessLost: lost,
      fetch: vi
        .fn()
        .mockResolvedValue(
          jsonResponse(
            { code: "CREDENTIAL_UNAUTHORIZED", message: "private-canary", requestId: "test" },
            401,
          ),
        ),
    }).credentials;
    const error: unknown = await api.list(signal()).catch((error: unknown) => error);
    expect(lost).toHaveBeenCalledOnce();
    expect(error).toMatchObject({ kind: "api", code: "CREDENTIAL_UNAUTHORIZED", status: 401 });
    expect(String(error)).not.toContain("private-canary");
  });
});
