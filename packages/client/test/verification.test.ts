import type { AiGameConfiguration } from "@neurochess/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { failures, initialGame } from "../../../test/api-responses.js";
import {
  createClient,
  IdentityVerificationFailure,
  RequestRateLimitFailure,
} from "../src/index.js";

const origin = "https://api.example.test";
const expectedIdentity = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const profile = {
  username: "Player",
  completed: true,
  avatar: { source: "initials", initials: "PL" },
};
const seat = { type: "ai", provider: "openai", modelId: "fixture", parameters: {} } as const;
const configuration: AiGameConfiguration = {
  mode: "ai_vs_ai",
  seats: { white: seat, black: seat },
};
const details = { configuration, snapshot: initialGame };
const session = {
  user: { id: expectedIdentity, email: "one@example.test", emailVerified: true },
  session: { generation: "a".repeat(64), expiresAt: "2027-01-01T00:00:00Z" },
};

afterEach(() => vi.useRealTimers());

describe("identity checks around protected requests", () => {
  it.each(["beforeRequest", "afterResponse", "direct"] as const)(
    "distinguishes a session limit from rejection of Start (%s)",
    async (phase) => {
      const fetch = vi.fn<typeof globalThis.fetch>();
      const signal = new AbortController().signal;
      const observer = createClient({ origin, expectedIdentity: "guest", signal, fetch });
      const client = createClient({
        origin,
        expectedIdentity,
        signal,
        fetch,
        async verify(checkSignal) {
          const current = await observer.auth.session(checkSignal);
          expect(current?.user.id).toBe(expectedIdentity);
        },
      });
      if (phase !== "beforeRequest") fetch.mockResolvedValueOnce(Response.json(session));

      if (phase === "afterResponse") {
        fetch.mockResolvedValueOnce(Response.json(details, { status: 201 }));
      }

      fetch.mockResolvedValueOnce(
        Response.json(
          phase === "direct"
            ? failures.limited
            : { ...failures.limited, code: "AUTH_RATE_LIMITED" },
          { status: 429, headers: { "Retry-After": "17" } },
        ),
      );

      const failure: unknown = await client.games
        .create(configuration)
        .catch((error: unknown) => error);
      const posts = fetch.mock.calls.filter(([, init]) => init?.method === "POST");
      expect(posts).toHaveLength(phase === "beforeRequest" ? 0 : 1);

      if (phase === "direct") {
        expect(failure).toBeInstanceOf(RequestRateLimitFailure);
        expect(failure).toMatchObject({ kind: "rate_limited", status: 429, retryAfterSeconds: 17 });
      } else {
        expect(failure).toBeInstanceOf(IdentityVerificationFailure);
        expect(failure).not.toBeInstanceOf(RequestRateLimitFailure);
        expect(failure).toMatchObject({
          kind: "verification",
          phase,
          retryAfterSeconds: 17,
          status: undefined,
          requestId: undefined,
        });
        expect(JSON.stringify(failure)).not.toContain(initialGame.gameId);
      }
    },
  );

  it.each([201, 409])(
    "withholds private data and nested failures after HTTP %i",
    async (status) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          Response.json(status === 201 ? details : failures.conflict, { status }),
        );
      const verify = vi
        .fn<() => Promise<void>>()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error("private-canary"));
      const client = createClient({
        origin,
        expectedIdentity,
        signal: new AbortController().signal,
        fetch,
        verify,
      });
      const failure: unknown = await client.games
        .create(configuration)
        .catch((error: unknown) => error);
      expect(failure).toMatchObject({ kind: "verification", phase: "afterResponse" });
      expect(JSON.stringify(failure)).not.toContain("private-canary");
      expect(JSON.stringify(failure)).not.toContain(initialGame.gameId);
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  for (const phase of ["beforeRequest", "afterResponse"]) {
    it.each(["caller", "lifetime"])(
      "stops waiting for " + phase + " on %s cancellation",
      async (scope) => {
        vi.useFakeTimers();
        const gate = Promise.withResolvers<void>();
        const verify = vi.fn<(signal: AbortSignal) => Promise<void>>();
        if (phase === "afterResponse") verify.mockResolvedValueOnce(undefined);
        verify.mockReturnValueOnce(gate.promise);
        const lifetime = new AbortController();
        const caller = new AbortController();
        const fetch = vi
          .fn<typeof globalThis.fetch>()
          .mockResolvedValueOnce(Response.json(profile));
        const client = createClient({
          origin,
          expectedIdentity,
          signal: lifetime.signal,
          fetch,
          verify,
        });
        const result = client.profiles.get(caller.signal).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(0);
        expect(verify).toHaveBeenCalledTimes(phase === "beforeRequest" ? 1 : 2);
        (scope === "caller" ? caller : lifetime).abort("private-canary");
        expect(verify.mock.calls.at(-1)?.[0].aborted).toBe(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(await Promise.race([result, Promise.resolve("still pending")])).toMatchObject({
          kind: "cancelled",
        });
        expect(vi.getTimerCount()).toBe(0);
        gate.reject(new Error("late rejection"));
        await vi.advanceTimersByTimeAsync(0);
        expect(fetch).toHaveBeenCalledTimes(phase === "beforeRequest" ? 0 : 1);
      },
    );
  }

  it("cancels credential verification even though its transport timer has not started", async () => {
    vi.useFakeTimers();
    const lifetime = new AbortController();
    const fetch = vi.fn<typeof globalThis.fetch>();
    const gate = Promise.withResolvers<void>();
    const client = createClient({
      origin,
      expectedIdentity,
      signal: lifetime.signal,
      fetch,
      verify: () => gate.promise,
    });
    const result = client.credentials.list().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(vi.getTimerCount()).toBe(0);
    lifetime.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(await Promise.race([result, Promise.resolve("still pending")])).toMatchObject({
      kind: "cancelled",
    });
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).not.toHaveBeenCalled();
  });
});
