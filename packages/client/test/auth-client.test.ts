import { describe, expect, it, vi } from "vitest";

import { jsonResponse } from "../../../test/http-fixtures.js";

import { ACCOUNT, testClient } from "./fixtures.js";

describe("account transport", () => {
  it("accepts a proxy rejection on a profile read", async () => {
    const api = testClient({
      expectedIdentity: ACCOUNT,
      fetch: async () =>
        jsonResponse({ code: "INVALID_REQUEST", message: "Rejected", requestId: "req-a" }, 400),
    });
    await expect(api.profiles.get(new AbortController().signal)).rejects.toMatchObject({
      kind: "api",
      status: 400,
      code: "INVALID_REQUEST",
      requestId: "req-a",
    });
  });

  it("distinguishes local email validation from an API rejection", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const api = testClient({ expectedIdentity: ACCOUNT, fetch });
    await expect(api.auth.forgot("invalid", new AbortController().signal)).rejects.toThrow(
      expect.objectContaining({ kind: "local", code: "AUTH_INVALID_REQUEST", status: undefined }),
    );
    expect(fetch).not.toHaveBeenCalled();
  });
  it("sends the observed account assertion on sign-out", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => jsonResponse({ success: true }));
    const api = testClient({ expectedIdentity: ACCOUNT, fetch });
    await api.auth.signOut(new AbortController().signal);
    expect(
      new Headers(fetch.mock.calls[0]?.[1]?.headers).get("x-neurochess-expected-account"),
    ).toBe(ACCOUNT);
  });
  it("uses validated credentialed requests and never retains server error prose", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      jsonResponse(
        { code: "AUTH_INVALID_CREDENTIALS", message: "secret-canary", requestId: "request" },
        401,
      ),
    );
    const api = testClient({ expectedIdentity: ACCOUNT, fetch });
    await expect(
      api.auth.signIn(
        { email: "a@example.com", password: "test-password" },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      kind: "api",
      status: 401,
      code: "AUTH_INVALID_CREDENTIALS",
      message: "AUTH_INVALID_CREDENTIALS",
    });
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
  });
  it("rejects unsafe provider redirects and malformed profile data", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      jsonResponse({ url: "https://evil.test/steal" }),
    );
    const api = testClient({ expectedIdentity: ACCOUNT, fetch });
    await expect(api.auth.social("google", new AbortController().signal)).rejects.toMatchObject({
      kind: "malformed",
      code: "AUTH_UNAVAILABLE",
    });
    fetch.mockResolvedValue(
      jsonResponse({
        username: "User",
        completed: true,
        avatar: { source: "github", initials: "US", url: "https://evil.test/image" },
      }),
    );
    await expect(api.profiles.get(new AbortController().signal)).rejects.toMatchObject({
      code: "AUTH_UNAVAILABLE",
    });
  });
  it("discards a response delivered after cancellation", async () => {
    const pending = Promise.withResolvers<Response>();
    const fetch = vi.fn<typeof globalThis.fetch>(() => pending.promise);
    const api = testClient({ expectedIdentity: ACCOUNT, fetch });
    const abort = new AbortController();
    const read = api.auth.session(abort.signal);
    abort.abort();
    pending.resolve(jsonResponse(null));
    await expect(read).rejects.toMatchObject({ code: "cancelled" });
  });
});
