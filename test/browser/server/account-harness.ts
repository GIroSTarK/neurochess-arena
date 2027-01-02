import { createHash, randomUUID } from "node:crypto";

import {
  authRateLimits,
  authSessions,
  authUsers,
  authVerifications,
  type DatabaseConnection,
  gameParticipants,
  games,
} from "@neurochess/database";
import { getIP } from "better-auth/api";
import { eq, inArray, or } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import {
  AUTH_BASE_PATH,
  AUTH_IP_HEADER,
  AUTH_IP_OPTIONS,
} from "../../../apps/api/src/auth/constants.js";
import type { AuthEmailSender } from "../../../apps/api/src/auth/email.js";
import { type AuthInvocation, createAccountAuth } from "../../../apps/api/src/auth/service.js";
import type { RoomEvents } from "../../../apps/api/src/realtime/room-events.js";
import { API_ORIGIN, TEST_CLIENT_COOKIE, WEB_ORIGIN } from "../environment.js";

// Only the disposable browser-test entrypoint installs these transports and routes.
export function accountHarness(database: DatabaseConnection, roomEvents?: RoomEvents) {
  const createdUserIds = new Set<string>();
  const createdSessionIds = new Set<string>();
  const states = new Set<string>();
  const rateLimitKeys = new Set<string>();
  const anonymousClient = randomUUID();
  const clientId = z.uuid();
  const messages: { email: string; kind: string; link: string }[] = [];
  const grants = new Map<string, { url: URL; provider: "google" | "github"; email: string }>();
  const accessTokens = new Map<string, string>();
  const createdCallback = `${WEB_ORIGIN}/?auth=fixture-account-created`;
  const sender: AuthEmailSender = {
    async send(message) {
      const link = /https?:\/\/\S+/.exec(message.text)?.[0];
      if (!link) throw new Error("Missing test email link");
      const url = new URL(link);
      const kind = url.pathname === "/auth/reset-password" ? "reset" : "verification";

      if (kind === "reset") {
        const token = new URLSearchParams(url.hash.slice(1)).get("token");
        if (!token) throw new Error("Missing test reset token");
        states.add(`reset-password:${token}`);
      }

      messages.push({
        email: message.to,
        kind,
        link,
      });
    },
  };
  const auth = createAccountAuth(
    database,
    {
      WEB_ORIGIN,
      BETTER_AUTH_URL: API_ORIGIN,
      BETTER_AUTH_SECRET: "browser-tests-only-auth-secret-not-for-deployment",
      GOOGLE_CLIENT_ID: "google-fixture-client",
      GOOGLE_CLIENT_SECRET: "google-fixture-secret",
      GITHUB_CLIENT_ID: "github-fixture-client",
      GITHUB_CLIENT_SECRET: "github-fixture-secret",
    },
    sender,
    roomEvents,
  );
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);

    if (
      [
        "https://oauth2.googleapis.com/token",
        "https://github.com/login/oauth/access_token",
      ].includes(request.url)
    ) {
      const body = new URLSearchParams(await request.text());
      const code = body.get("code") ?? "";
      const grant = grants.get(code);
      grants.delete(code);

      if (
        body.get("redirect_uri") !== grant?.url.searchParams.get("redirect_uri") ||
        createHash("sha256")
          .update(body.get("code_verifier") ?? "")
          .digest("base64url") !== grant.url.searchParams.get("code_challenge")
      ) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }

      const accessToken = randomUUID();
      accessTokens.set(accessToken, grant.email);
      const claims = {
        sub: grant.email,
        email: grant.email,
        email_verified: true,
        picture: "https://lh3.googleusercontent.com/fixture-avatar",
        iss: "https://accounts.google.com",
        aud: "google-fixture-client",
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      };
      const idToken = [
        Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url"),
        Buffer.from(JSON.stringify(claims)).toString("base64url"),
        "fixture-signature",
      ].join(".");

      return Response.json({
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: 3600,
        ...(grant.provider === "google" ? { id_token: idToken } : {}),
      });
    }

    if (
      ["https://api.github.com/user", "https://api.github.com/user/emails"].includes(request.url)
    ) {
      const email = accessTokens.get(
        request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "",
      );
      if (!email) return Response.json({}, { status: 401 });

      return Response.json(
        request.url.endsWith("/emails")
          ? [{ email, primary: true, verified: true }]
          : {
              id: parseInt(createHash("sha256").update(email).digest("hex").slice(0, 10), 16),
              login: "fixture",
              email: null,
              avatar_url: "https://avatars.githubusercontent.com/u/12345",
            },
      );
    }

    throw new Error("Unexpected browser fixture transport");
  };

  return {
    auth: {
      ...auth,
      async handle(
        { request, action }: AuthInvocation,
        onFailure?: () => void,
        onCleanupFailure?: () => void,
      ) {
        const headers = new Headers(request.headers);
        if (!headers.has(AUTH_IP_HEADER)) headers.set(AUTH_IP_HEADER, "2001:db8::1");
        const path = new URL(request.url).pathname;
        // Match Better Auth's IPv6 subnet normalization and base-relative endpoint.
        const ip = getIP(headers, { advanced: { ipAddress: AUTH_IP_OPTIONS } });
        if (!ip) throw new Error("Missing browser fixture IP");
        rateLimitKeys.add(`${ip}|${path.slice(AUTH_BASE_PATH.length)}`);
        const social = path === "/api/auth/sign-in/social";
        const body = social
          ? JSON.stringify({
              ...z.record(z.string(), z.unknown()).parse(await request.clone().json()),
              newUserCallbackURL: createdCallback,
            })
          : undefined;
        const response = await auth.handle(
          { action, request: new Request(request, { headers, ...(body ? { body } : {}) }) },
          onFailure,
          onCleanupFailure,
        );

        if (path === "/api/auth/sign-up/email" && response.ok) {
          const { user } = z
            .object({ user: z.object({ id: z.uuid() }) })
            .parse(await response.clone().json());
          // Duplicate registration returns a synthetic, unpersisted ID. Never claim
          // an existing user by looking up the email supplied to an auth operation.
          const [created] = await database.db
            .select({ id: authUsers.id })
            .from(authUsers)
            .where(eq(authUsers.id, user.id));
          if (created) createdUserIds.add(created.id);
        }

        if (social && response.ok) {
          const { url } = z.object({ url: z.url() }).parse(await response.clone().json());
          const state = new URL(url).searchParams.get("state");
          // Better Auth's key for database-backed OAuth state; its helper is not exported.
          if (state) states.add(`auth-state:${state}`);
        }

        const location = response.headers.get("location");
        const callbackSession =
          path.startsWith("/api/auth/callback/") &&
          (location === createdCallback || location === `${WEB_ORIGIN}/?auth=signed-in`);
        const session =
          callbackSession || (path === "/api/auth/sign-in/email" && response.ok)
            ? await auth.resolve(
                new Headers({
                  cookie: response.headers
                    .getSetCookie()
                    .map((value) => value.split(";")[0])
                    .join("; "),
                }),
              )
            : null;
        if (session) createdSessionIds.add(session.sessionId);

        // Better Auth selects this server-controlled destination only for isRegister.
        // Restore the canonical callback before the normal API bridge sees it.
        if (
          path.startsWith("/api/auth/callback/") &&
          response.headers.get("location") === createdCallback
        ) {
          if (!session) throw new Error("Created OAuth fixture session is unavailable");
          createdUserIds.add(session.userId);
          const projected = new Headers(response.headers);
          projected.set("location", `${WEB_ORIGIN}/?auth=signed-in`);

          return new Response(response.body, { status: response.status, headers: projected });
        }

        return response;
      },
    },
    identifyClient: async (request: FastifyRequest) => {
      // The test server sees all engines as loopback. Establish the browser identity
      // before both the HTTP IP budget and the downstream auth/socket checks.
      const client =
        clientId.safeParse(request.cookies[TEST_CLIENT_COOKIE]).data ?? anonymousClient;
      const address =
        "2001:db8:" +
        (createHash("sha256").update(client).digest("hex").slice(0, 24).match(/.{4}/g)?.join(":") ??
          "1");
      Object.defineProperty(request, "ip", { value: address });
    },
    install(app: FastifyInstance) {
      app.post("/__test__/mail", async (request, reply) => {
        const { email, kind } = z
          .object({ email: z.email(), kind: z.enum(["verification", "reset"]) })
          .parse(request.body);
        reply.header("cache-control", "no-store");

        return {
          link:
            messages.findLast((message) => message.email === email && message.kind === kind)
              ?.link ?? null,
        };
      });
      app.post("/__test__/oauth", async (request, reply) => {
        const input = z
          .object({
            provider: z.enum(["google", "github"]),
            url: z.url(),
            email: z.email(),
            cancel: z.boolean(),
          })
          .parse(request.body);
        const url = new URL(input.url);
        const state = url.searchParams.get("state");
        if (!state) return reply.code(400).send({});
        const callback = new URL(`/api/auth/callback/${input.provider}`, API_ORIGIN);
        callback.searchParams.set("state", state);
        callback.searchParams.set(
          "iss",
          input.provider === "google"
            ? "https://accounts.google.com"
            : "https://github.com/login/oauth",
        );

        if (input.cancel) callback.searchParams.set("error", "access_denied");
        else {
          const code = randomUUID();
          grants.set(code, { url, provider: input.provider, email: input.email });
          callback.searchParams.set("code", code);
        }

        reply.header("cache-control", "no-store");

        return { url: callback.href };
      });
    },
    async close() {
      globalThis.fetch = originalFetch;

      if (createdSessionIds.size) {
        await database.db
          .delete(authSessions)
          .where(inArray(authSessions.id, [...createdSessionIds]));
      }

      if (createdUserIds.size) {
        const ids = [...createdUserIds];
        await database.db.transaction(async (tx) => {
          await tx
            .delete(games)
            .where(
              or(
                inArray(games.ownerUserId, ids),
                inArray(
                  games.id,
                  tx
                    .select({ id: gameParticipants.gameId })
                    .from(gameParticipants)
                    .where(inArray(gameParticipants.userId, ids)),
                ),
              ),
            );
          await tx.delete(authVerifications).where(inArray(authVerifications.value, ids));
          await tx.delete(authUsers).where(inArray(authUsers.id, ids));
        });
      }

      if (states.size) {
        await database.db
          .delete(authVerifications)
          .where(inArray(authVerifications.identifier, [...states]));
      }

      if (rateLimitKeys.size) {
        await database.db
          .delete(authRateLimits)
          .where(inArray(authRateLimits.key, [...rateLimitKeys]));
      }
    },
  };
}
