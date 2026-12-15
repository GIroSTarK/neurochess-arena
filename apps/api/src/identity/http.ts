import { expectedAccountSchema, gameIdentityIntentSchema } from "@neurochess/contracts";
import type { FastifyReply, FastifyRequest } from "fastify";

import { AUTH_COOKIE_PREFIX } from "../auth/constants.js";
import type { AccountAuth } from "../auth/service.js";
import { GameRequestError } from "../games/errors.js";
import { authenticateGuestRequest } from "../guests/http.js";
import type { GuestService } from "../guests/service.js";
import { enforcePrincipalLimit } from "../limits/http.js";

import type { Principal } from "./principal.js";

export async function requestAccount(
  auth: AccountAuth | undefined,
  request: FastifyRequest,
  allowStaleCookie = false,
) {
  const account = await auth?.resolve(
    new Headers(request.headers.cookie ? { cookie: request.headers.cookie } : {}),
  );
  if (
    !account &&
    !allowStaleCookie &&
    (Object.hasOwn(request.cookies, `__Secure-${AUTH_COOKIE_PREFIX}.session_token`) ||
      Object.hasOwn(request.cookies, `${AUTH_COOKIE_PREFIX}.session_token`))
  ) {
    throw new GameRequestError("UNAUTHORIZED");
  }
  return account;
}

export async function publicPrincipalFor(
  options: { auth?: AccountAuth; guests: GuestService },
  request: FastifyRequest,
  reply: FastifyReply,
  access: "public" | "account" | "room" = "public",
): Promise<Principal> {
  const intent = gameIdentityIntentSchema.safeParse(request.headers["x-neurochess-identity"]);
  const expected = expectedAccountSchema.safeParse(
    request.headers["x-neurochess-expected-account"],
  );
  if (!intent.success || !expected.success) throw new GameRequestError("INVALID_REQUEST");
  // A room admission must also pass the cookie-only WebSocket handshake.
  const account = await requestAccount(
    options.auth,
    request,
    access === "public" && intent.data === "guest",
  );
  // This assertion can only deny authority derived from the cookie, never grant it.
  if (expected.data !== undefined && expected.data !== (account?.userId ?? "guest")) {
    throw new GameRequestError("UNAUTHORIZED");
  }
  if (account) {
    enforcePrincipalLimit(request, account);
    return account;
  }
  if (access === "account" || intent.data === "account") {
    throw new GameRequestError("UNAUTHORIZED");
  }
  return authenticateGuestRequest(options.guests, request, reply);
}
