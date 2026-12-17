import { safeErrorResponseSchema } from "@neurochess/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "./app.js";
import { createLoggerOptions } from "./logger.js";

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe("API response security", () => {
  it.each([
    [400, "/sandbox/games/game-canary%ZZ", "REQUEST_REJECTED"],
    [414, `/games/game-canary${"a".repeat(100)}`, "REQUEST_REJECTED"],
    [404, "/sandbox/games/game-canary", "NOT_FOUND"],
    [500, "/games/game-canary", "INTERNAL_SERVER_ERROR"],
  ] as const)(
    "keeps private paths and diagnostics out of %i responses and logs",
    async (status, path, code) => {
      const logs: string[] = [];
      const app = await buildApp({
        webOrigin: "https://arena.test",
        readiness: { check: async () => undefined },
        logger: {
          ...createLoggerOptions("info"),
          stream: { write: (chunk: string) => logs.push(chunk) },
        },
      });
      apps.push(app);
      app.get("/games/:gameId", async (request) => {
        throw new TypeError(`diagnostic-canary ${request.url}`, {
          cause: new Error("cause-canary"),
        });
      });

      const response = await app.inject({
        url: `${path}?token=query-canary`,
        headers: { authorization: "Bearer header-canary", cookie: "session=cookie-canary" },
      });

      expect(response.statusCode).toBe(status);
      expect(response.body).not.toContain("canary");
      const error = safeErrorResponseSchema.parse(response.json());
      expect(error.code).toBe(code);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
      expect(logs.join("")).not.toContain("canary");
      if (status === 500) {
        expect(logs.map((line): unknown => JSON.parse(line))).toContainEqual(
          expect.objectContaining({
            reqId: error.requestId,
            msg: "Request failed",
            err: { name: "TypeError" },
          }),
        );
      }
    },
  );

  it("protects successful, rejected, unavailable and preflight responses", async () => {
    const app = await buildApp({
      webOrigin: "https://arena.example.com",
      readiness: {
        check: async () => {
          throw new Error("private-database-canary");
        },
      },
    });
    apps.push(app);
    for (const input of [
      { method: "GET" as const, url: "/health", status: 200 },
      { method: "GET" as const, url: "/ready", status: 503 },
      { method: "GET" as const, url: "/missing?token=private-callback-canary", status: 404 },
      {
        method: "OPTIONS" as const,
        url: "/health",
        status: 204,
        headers: {
          origin: "https://arena.example.com",
          "access-control-request-method": "GET",
        },
      },
    ]) {
      const response = await app.inject(input);
      expect(response.statusCode).toBe(input.status);
      expect(response.headers).toMatchObject({
        "cache-control": "no-store",
        "content-security-policy":
          "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "referrer-policy": "no-referrer",
        "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
        "cross-origin-resource-policy": "same-site",
      });
      expect(response.body).not.toContain("canary");
      expect(response.headers["cross-origin-embedder-policy"]).toBeUndefined();
    }
  });

  it("keeps early proxy rejection private before CORS or route admission", async () => {
    const app = await buildApp({
      webOrigin: "https://arena.example.com",
      trustedProxyIp: "127.0.0.1",
      readiness: { check: async () => undefined },
    });
    apps.push(app);
    const response = await app.inject({ url: "/health", remoteAddress: "127.0.0.1" });
    expect(response.statusCode).toBe(400);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });
});
