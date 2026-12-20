import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { jsonResponse } from "../../../test/http-fixtures.js";
import { createHttpRequest, type HttpFailureKind } from "../src/transport/http.js";

class TestFailure extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const errors = {
  schema: z.object({ code: z.literal("FORBIDDEN"), requestId: z.string(), message: z.string() }),
  failure: (kind: HttpFailureKind) => new TestFailure(kind),
  isFailure: (error: unknown): error is TestFailure => error instanceof TestFailure,
  fromResponse: (
    error: { code: "FORBIDDEN"; requestId: string; message: string },
    context: string | undefined,
  ) => new TestFailure(context ? `${error.code}:${context}` : error.code),
};
const schema = z.object({ status: z.literal("ready") });
const signal = () => new AbortController().signal;

afterEach(() => vi.useRealTimers());

describe("shared HTTP transport", () => {
  it.each([25, 190_000])(
    "keeps 429 and cancels a stalled body with a %i ms deadline",
    async (timeoutMs) => {
      vi.useFakeTimers();
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          // Even a parseable prefix can be followed by untrusted trailing data.
          controller.enqueue(
            new TextEncoder().encode(
              JSON.stringify({
                code: "RATE_LIMITED",
                message: "Wait",
                requestId: "req-1",
              }),
            ),
          );
        },
        cancel,
      });
      const fetch = vi.fn<typeof globalThis.fetch>(
        async () => new Response(body, { status: 429, headers: { "Retry-After": "7" } }),
      );
      const request = createHttpRequest({
        baseUrl: "https://api.example.test",
        fetch,
        errors,
        timeoutMs,
      });
      const expected = {
        kind: "rate_limited",
        status: 429,
        retryAfterSeconds: 7,
        requestId: undefined,
      };
      const result = request("/example", schema, signal()).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(500);
      expect(await Promise.race([result, Promise.resolve("still pending")])).toMatchObject(
        expected,
      );
      expect(cancel).toHaveBeenCalledOnce();
      await expect(request("/example", schema, signal())).rejects.toMatchObject(expected);
      expect(fetch).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("honors caller cancellation while reading optional 429 diagnostics", async () => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const request = createHttpRequest({
      baseUrl: "https://api.example.test",
      errors,
      fetch: async () => new Response(body, { status: 429 }),
    });
    const pending = request("/example", schema, caller.signal);
    await vi.advanceTimersByTimeAsync(0);
    caller.abort();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("discards oversized 429 diagnostics without losing the cooldown", async () => {
    const request = createHttpRequest({
      baseUrl: "https://api.example.test",
      errors,
      fetch: async () =>
        Response.json(
          {
            code: "RATE_LIMITED",
            message: "x".repeat(5000),
            requestId: "req-1",
          },
          { status: 429, headers: { "Retry-After": "17" } },
        ),
    });
    await expect(request("/example", schema, signal())).rejects.toMatchObject({
      kind: "rate_limited",
      status: 429,
      retryAfterSeconds: 17,
      requestId: undefined,
    });
  });

  it("does not install a cooldown from an obsolete response after request cancellation", async () => {
    const late = Promise.withResolvers<Response>();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockReturnValueOnce(late.promise)
      .mockImplementation(async () => jsonResponse({ status: "ready" }));
    const request = createHttpRequest({ baseUrl: "https://api.example.test", fetch, errors });
    const old = new AbortController();
    const pending = request("/example", schema, old.signal);
    old.abort();
    late.resolve(new Response(null, { status: 429, headers: { "Retry-After": "60" } }));
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
    await expect(request("/example", schema, signal())).resolves.toEqual({ status: "ready" });
  });
  it("contains invalid URL errors at the safe transport boundary", async () => {
    const request = createHttpRequest({ baseUrl: "private-canary", errors });
    await expect(request("/example", schema, signal())).rejects.toMatchObject({
      code: "malformed",
    });
  });
  it("shares bounded cooldowns across clients in one identity lifetime and isolates a replacement identity", async () => {
    const owner = new AbortController();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "60" } }))
      .mockImplementation(async () => jsonResponse({ status: "ready" }));
    const options = { baseUrl: "https://api.example.test", fetch, errors, signal: owner.signal };
    await expect(
      createHttpRequest(options)("/example", schema, signal(), {}),
    ).rejects.toMatchObject({ kind: "rate_limited" });
    await expect(
      createHttpRequest(options)("/example", schema, signal(), {}),
    ).rejects.toMatchObject({ kind: "rate_limited" });
    expect(fetch).toHaveBeenCalledOnce();
    owner.abort();
    await expect(
      createHttpRequest({ ...options, signal: new AbortController().signal })(
        "/example",
        schema,
        signal(),
        {},
      ),
    ).resolves.toEqual({ status: "ready" });
  });
  it("keeps rate limits distinct, honors Retry-After without automatic writes, and discards bodies", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        new Response("private-key", { status: 429, headers: { "Retry-After": "17" } }),
      );
    const request = createHttpRequest({ baseUrl: "https://api.example.test", fetch, errors });
    const failure = await request("/example", schema, signal(), { confirm: true }).catch(
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ kind: "rate_limited", retryAfterSeconds: 17 });
    expect(JSON.stringify(failure)).not.toContain("private-key");
    expect(fetch).toHaveBeenCalledOnce();
    await expect(request("/example", schema, signal(), { confirm: true })).rejects.toMatchObject({
      kind: "rate_limited",
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([null, "0", "-1", "999999999999", "private-key"])(
    "uses a bounded wait for invalid Retry-After",
    async (value) => {
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
        new Response(null, {
          status: 429,
          headers: value === null ? {} : { "Retry-After": value },
        }),
      );
      const request = createHttpRequest({ baseUrl: "https://api.example.test", fetch, errors });
      await expect(request("/example", schema, signal())).rejects.toMatchObject({
        kind: "rate_limited",
        retryAfterSeconds: 60,
      });
    },
  );

  it("allows an explicit retry after cooldown and keeps other endpoints usable", async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "2" } }))
      .mockImplementation(async () => jsonResponse({ status: "ready" }));
    const request = createHttpRequest({ baseUrl: "https://api.example.test", fetch, errors });
    await expect(request("/limited", schema, signal(), {})).rejects.toMatchObject({
      kind: "rate_limited",
    });
    await expect(request("/control", schema, signal(), {})).resolves.toEqual({ status: "ready" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetch).toHaveBeenCalledTimes(2);
    await expect(request("/limited", schema, signal(), {})).resolves.toEqual({ status: "ready" });
  });
  it("validates responses and sends private JSON requests with per-request headers", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(jsonResponse({ status: "ready" }));
    const request = createHttpRequest({
      baseUrl: "https://api.example.test",
      fetch,
      errors,
      headers: { "x-neurochess-identity": "account" },
    });
    await expect(
      request(
        "/example",
        schema,
        signal(),
        { confirm: true },
        {
          expectedAccount: "account-id",
        },
      ),
    ).resolves.toEqual({ status: "ready" });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(new URL("https://api.example.test/example"), {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: {
        accept: "application/json",
        "x-neurochess-identity": "account",
        "x-neurochess-expected-account": "account-id",
        "content-type": "application/json",
      },
      body: '{"confirm":true}',
      signal: expect.any(AbortSignal) as unknown,
    });
  });

  it.each([
    { name: "invalid JSON", response: () => new Response("private-canary"), code: "malformed" },
    {
      name: "invalid success",
      response: () => jsonResponse({ status: "private-canary" }),
      code: "malformed",
    },
    {
      name: "unknown error",
      response: () => jsonResponse({ code: "private-canary" }, 400),
      code: "malformed",
    },
    {
      name: "safe error",
      response: () =>
        jsonResponse({ code: "FORBIDDEN", message: "private-canary", requestId: "req-1" }, 403),
      code: "FORBIDDEN:resource",
    },
  ])("maps $name without retaining response prose", async ({ response, code }) => {
    const request = createHttpRequest({
      baseUrl: "https://api.example.test",
      fetch: vi.fn().mockResolvedValue(response()),
      errors,
    });
    const error: unknown = await request("/games/unfinished", schema, signal(), undefined, {
      errorContext: "resource",
    }).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(TestFailure);
    expect(error).toMatchObject({ code, message: code });
    expect(JSON.stringify(error)).not.toContain("private-canary");
  });

  it("maps network errors without retaining exceptions or retrying", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("private-canary"));
    const request = createHttpRequest({ baseUrl: "https://api.example.test", fetch, errors });
    await expect(request("/example", schema, signal())).rejects.toMatchObject({
      code: "network",
      message: "network",
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("accepts a declared status without bypassing response validation", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(jsonResponse({ status: "ready" }, 503));
    const request = createHttpRequest({ baseUrl: "https://api.example.test", fetch, errors });
    await expect(
      request("/ready", schema, signal(), undefined, { acceptStatus: 503 }),
    ).resolves.toEqual({ status: "ready" });
    fetch.mockResolvedValue(jsonResponse({ status: "private-canary" }, 503));
    await expect(
      request("/ready", schema, signal(), undefined, { acceptStatus: 503 }),
    ).rejects.toMatchObject({ code: "malformed" });
  });

  it.each(["request", "owner"] as const)(
    "fences late responses after %s cancellation and cleans up",
    async (cancelled) => {
      vi.useFakeTimers();
      const pending = Promise.withResolvers<Response>();
      const caller = new AbortController();
      const owner = new AbortController();
      const removeCaller = vi.spyOn(caller.signal, "removeEventListener");
      const removeOwner = vi.spyOn(owner.signal, "removeEventListener");
      const fetch = vi.fn<typeof globalThis.fetch>(() => pending.promise);
      const request = createHttpRequest({
        baseUrl: "https://api.example.test",
        fetch,
        errors,
        signal: owner.signal,
      });
      const result = request("/example", schema, caller.signal);
      (cancelled === "request" ? caller : owner).abort("private-canary");
      pending.resolve(jsonResponse({ status: "ready" }));
      await expect(result).rejects.toMatchObject({ code: "cancelled" });
      expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(removeCaller).toHaveBeenCalledOnce();
      expect(removeOwner).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      await expect(request("/example", schema, caller.signal)).rejects.toMatchObject({
        code: "cancelled",
      });
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  it("distinguishes timeout from owner cancellation when both occur", async () => {
    vi.useFakeTimers();
    const pending = Promise.withResolvers<Response>();
    const caller = new AbortController();
    const request = createHttpRequest({
      baseUrl: "https://api.example.test",
      fetch: vi.fn(() => pending.promise),
      errors,
      timeoutMs: 25,
    });
    const result = request("/example", schema, caller.signal);
    await vi.advanceTimersByTimeAsync(25);
    caller.abort();
    pending.reject(new Error("private-canary"));
    await expect(result).rejects.toMatchObject({ code: "cancelled" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])(
    "preserves preparation timing with timeoutAfterPreparation=%s",
    async (timeoutAfterPreparation) => {
      vi.useFakeTimers();
      const preparation = Promise.withResolvers<void>();
      const fetch = vi.fn<typeof globalThis.fetch>(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            if (init?.signal?.aborted) reject(new Error("private-canary"));
            init?.signal?.addEventListener("abort", () => reject(new Error("private-canary")), {
              once: true,
            });
          }),
      );
      const request = createHttpRequest({
        baseUrl: "https://api.example.test",
        fetch,
        errors,
        beforeRequest: () => preparation.promise,
        timeoutAfterPreparation,
      });
      const result = request("/example", schema, signal(), undefined, { timeoutMs: 25 }).catch(
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(25);
      expect(fetch).not.toHaveBeenCalled();
      if (!timeoutAfterPreparation) {
        expect(await Promise.race([result, Promise.resolve("still pending")])).toMatchObject({
          code: "timeout",
        });
      }
      preparation.resolve();
      await vi.advanceTimersByTimeAsync(0);
      if (timeoutAfterPreparation) {
        expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(25);
      }
      expect(await result).toMatchObject({ code: "timeout" });
      expect(fetch).toHaveBeenCalledTimes(timeoutAfterPreparation ? 1 : 0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("fences identity loss during successful response verification", async () => {
    const owner = new AbortController();
    const verification = Promise.withResolvers<void>();
    const afterResponse = vi.fn(() => verification.promise);
    const request = createHttpRequest({
      baseUrl: "https://api.example.test",
      fetch: vi.fn().mockResolvedValue(jsonResponse({ status: "ready" })),
      errors,
      signal: owner.signal,
      afterResponse,
    });
    const result = request("/example", schema, signal());
    await vi.waitFor(() => expect(afterResponse).toHaveBeenCalledOnce());
    owner.abort();
    verification.resolve();
    await expect(result).rejects.toMatchObject({ code: "cancelled" });
  });

  it("preserves a completed transport while successful identity verification finishes", async () => {
    vi.useFakeTimers();
    const verification = Promise.withResolvers<void>();
    const afterResponse = vi.fn(() => verification.promise);
    const request = createHttpRequest({
      baseUrl: "https://api.example.test",
      fetch: vi.fn().mockResolvedValue(jsonResponse({ status: "ready" })),
      errors,
      timeoutMs: 25,
      afterResponse,
    });
    const result = request("/example", schema, signal());
    await vi.advanceTimersByTimeAsync(0);
    expect(afterResponse).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(25);
    verification.resolve();
    await expect(result).resolves.toEqual({ status: "ready" });
    expect(vi.getTimerCount()).toBe(0);
  });
});
