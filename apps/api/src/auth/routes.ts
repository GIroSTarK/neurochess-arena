import { type AuthErrorCode, authErrorResponseSchema } from "@neurochess/contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import { clientIp } from "../limits/proxy.js";
import { authErrorMessages } from "../locales/en.js";

import { ACCOUNT_SESSION_COOKIES, AUTH_BASE_PATH, AUTH_IP_HEADER } from "./constants.js";
import { oauthAuthorizationEndpoints } from "./oauth.js";
import { type AuthOperation, authOperations, authRoutes } from "./operations.js";
import type { AccountAuth } from "./service.js";

const libraryErrorSchema = z.object({ code: z.string() });

function authHeaders(request: FastifyRequest, operation: AuthOperation) {
  const headers = new Headers();

  for (const name of [
    "origin",
    "content-type",
    "user-agent",
    "sec-fetch-site",
    "sec-fetch-mode",
    "sec-fetch-dest",
  ]) {
    const value = request.headers[name];
    if (typeof value === "string") headers.set(name, value);
  }

  // Email flows and OAuth initiation must not inherit another account's session.
  if (operation.cookies && request.headers.cookie) headers.set("cookie", request.headers.cookie);
  // Only the verified direct proxy may supply a client address.
  headers.set(AUTH_IP_HEADER, clientIp(request));

  return headers;
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  options: { auth: AccountAuth; webOrigin: string },
) {
  const routes = authRoutes(options.auth);
  const operations = new WeakMap<FastifyRequest, AuthOperation>();
  const fail = (
    request: FastifyRequest,
    reply: FastifyReply,
    status: number,
    code?: AuthErrorCode,
  ) => {
    if (
      operations.get(request) === authOperations.verify &&
      request.headers.accept?.includes("text/html")
    ) {
      const safeCode =
        code ??
        (status >= 500
          ? "AUTH_UNAVAILABLE"
          : status === 429
            ? "AUTH_RATE_LIMITED"
            : "AUTH_INVALID_TOKEN");

      return reply
        .code(303)
        .header("location", `${options.webOrigin}/?auth=verification-error&code=${safeCode}`)
        .send();
    }

    return sendError(request, reply, status, code);
  };
  const oauthFailure = (reply: FastifyReply, code: AuthErrorCode = "AUTH_OAUTH_FAILED") =>
    reply
      .code(303)
      .header("location", `${options.webOrigin}/?auth=oauth-error&code=${code}`)
      .send();
  app.addHook("onClose", async () => options.auth.close?.());
  app.addHook("onRequest", async (request, reply) => {
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    const path = request.url.split("?", 1)[0] ?? "";
    const operation = routes.get(`${request.method} ${path}`);
    if (!operation) return fail(request, reply, 404);
    operations.set(request, operation);

    if (
      (request.headers.origin !== undefined && request.headers.origin !== options.webOrigin) ||
      (request.method === "POST" && request.headers.origin !== options.webOrigin)
    ) {
      return fail(request, reply, 403);
    }
  });

  app.setErrorHandler((_error, request, reply) => fail(request, reply, 400));
  app.route({
    method: ["GET", "POST"],
    url: `${AUTH_BASE_PATH}/*`,
    bodyLimit: 16_384,
    async handler(request, reply) {
      const operation = operations.get(request);
      if (!operation) return fail(request, reply, 404);
      const isCallback = operation.response === "callback";
      const input = operation.input.safeParse({ query: request.query, body: request.body });

      if (
        !input.success ||
        (operation.method === "POST" &&
          !request.headers["content-type"]?.match(/^application\/json(?:\s*;|$)/i))
      ) {
        if (isCallback) return oauthFailure(reply);

        return fail(request, reply, 400);
      }

      const { body, action, provider } = input.data;

      if (provider && !options.auth.oauthProviders?.includes(provider)) {
        return fail(request, reply, 404);
      }

      const headers = authHeaders(request, operation);

      try {
        if (operation.expectedAccount) {
          const expected = operation.expectedAccount.safeParse(
            request.headers["x-neurochess-expected-account"],
          );
          if (!expected.success) return await fail(request, reply, 400);

          if (expected.data !== undefined) {
            const account = await options.auth.resolve(headers);
            if (expected.data !== account?.userId) return await fail(request, reply, 401);
          }
        }

        const libraryBody = provider
          ? {
              provider,
              disableRedirect: true,
              callbackURL: `${options.webOrigin}/?auth=signed-in`,
              newUserCallbackURL: `${options.webOrigin}/?auth=signed-in`,
              errorCallbackURL: `${options.webOrigin}/?auth=oauth-error`,
            }
          : body;
        const logger = request.log;
        const response = await options.auth.handle(
          {
            action: action ?? { kind: "plain" },
            request: new Request(`${options.auth.baseURL}${request.url}`, {
              method: operation.method,
              headers,
              ...(libraryBody ? { body: JSON.stringify(libraryBody) } : {}),
            }),
          },
          () =>
            logger.warn(
              { event: "auth_email_delivery_failed" },
              "Authentication email delivery failed",
            ),
          () => logger.error("Shared room cleanup failed"),
        );
        const cookies = response.headers.getSetCookie();
        if (cookies.length) reply.header("set-cookie", cookies);
        const retryAfter =
          response.headers.get("retry-after") ?? response.headers.get("x-retry-after");
        if (retryAfter && /^\d+$/.test(retryAfter)) reply.header("retry-after", retryAfter);

        if (operation.response === "callback") {
          const location = response.headers.get("location");

          if (response.status >= 300 && response.status < 400 && location) {
            if (location === `${options.webOrigin}/?auth=signed-in`) {
              return await reply.code(303).header("location", location).send();
            }

            const errorUrl = new URL(location);
            const code =
              errorUrl.origin === options.webOrigin && errorUrl.pathname === "/"
                ? safeOAuthError(errorUrl.searchParams.get("error"))
                : "AUTH_OAUTH_FAILED";

            return await oauthFailure(reply, code);
          }

          const error = libraryErrorSchema.safeParse(await response.json().catch(() => null));

          return await oauthFailure(reply, safeOAuthError(error.success ? error.data.code : null));
        }

        if (!response.ok) {
          const error = libraryErrorSchema.safeParse(await response.json().catch(() => null));
          const code = error.success ? safeLibraryError(error.data.code) : undefined;

          return await fail(request, reply, response.status, code);
        }

        const payload: unknown = await response.json();

        if (operation === authOperations.social) {
          const result = authOperations.social.response.parse(payload);
          const url = new URL(result.url);

          if (
            !provider ||
            `${url.origin}${url.pathname}` !== oauthAuthorizationEndpoints[provider] ||
            url.username ||
            url.password ||
            url.hash
          ) {
            throw new Error("Invalid OAuth authorization destination");
          }

          return await reply.code(response.status).send(result);
        }

        const projected = operation.response.parse(payload);

        if (operation === authOperations.session && response.status === 200 && projected === null) {
          // Better Auth can return null for an invalid signature without expiring the
          // cookie. Its presence alone blocks the guest's next room request and upgrade.
          for (const name of ACCOUNT_SESSION_COOKIES) {
            if (
              Object.hasOwn(request.cookies, name) &&
              !cookies.some((c) => c.startsWith(`${name}=`))
            ) {
              reply.clearCookie(name, { path: "/", secure: true, httpOnly: true, sameSite: "lax" });
            }
          }
        }

        if (operation === authOperations.verify) {
          return await reply
            .code(303)
            .header("location", `${options.webOrigin}/?auth=email-verified`)
            .send();
        }

        return await reply.code(response.status).send(projected);
      } catch {
        request.log.error("Authentication request failed");
        if (isCallback) return oauthFailure(reply);

        return fail(request, reply, 500);
      }
    },
  });
}

function safeOAuthError(code: string | null): AuthErrorCode {
  switch (code) {
    case "access_denied":
      return "AUTH_OAUTH_CANCELLED";
    case "account_not_linked":
      return "AUTH_OAUTH_ACCOUNT_CONFLICT";
    case "email_not_found":
    case "email_not_verified":
    case "AUTH_OAUTH_EMAIL_UNAVAILABLE":
      return "AUTH_OAUTH_EMAIL_UNAVAILABLE";
    default:
      return "AUTH_OAUTH_FAILED";
  }
}

function safeLibraryError(code: string): AuthErrorCode | undefined {
  switch (code) {
    case "AUTH_REAUTH_REQUIRED":
      return "AUTH_REAUTH_REQUIRED";
    case "EMAIL_NOT_VERIFIED":
      return "AUTH_EMAIL_NOT_VERIFIED";
    case "INVALID_EMAIL_OR_PASSWORD":
      return "AUTH_INVALID_CREDENTIALS";
    case "INVALID_TOKEN":
    case "TOKEN_EXPIRED":
      return "AUTH_INVALID_TOKEN";
    default:
      return undefined;
  }
}

function sendError(
  request: FastifyRequest,
  reply: FastifyReply,
  status: number,
  errorCode?: AuthErrorCode,
) {
  const code: AuthErrorCode =
    errorCode ??
    (status === 401
      ? "AUTH_UNAUTHORIZED"
      : status === 403
        ? "AUTH_FORBIDDEN"
        : status === 404
          ? "AUTH_NOT_FOUND"
          : status === 429
            ? "AUTH_RATE_LIMITED"
            : status >= 500
              ? "AUTH_UNAVAILABLE"
              : "AUTH_INVALID_REQUEST");

  return reply.code(status).send(
    authErrorResponseSchema.parse({
      code,
      message: authErrorMessages[code],
      requestId: request.id,
    }),
  );
}
