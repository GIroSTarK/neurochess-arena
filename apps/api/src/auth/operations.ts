import { createHash } from "node:crypto";

import {
  authAcceptedResponseSchema,
  authDeleteAccountRequestSchema,
  authEmailRequestSchema,
  authEmptyRequestSchema,
  authOAuthCallbackQuerySchema,
  type AuthOAuthProvider,
  authOAuthProviderSchema,
  authOAuthSignInRequestSchema,
  authOAuthSignInResponseSchema,
  authRegistrationRequestSchema,
  authResetPasswordRequestSchema,
  authSessionResponseSchema,
  authSignInRequestSchema,
  authSignOutResponseSchema,
  authSuccessResponseSchema,
  authVerificationQuerySchema,
  expectedAccountIdSchema,
  expectedAccountSchema,
} from "@neurochess/contracts";
import { z } from "zod";

import { authEmailAcceptedMessage } from "../locales/en.js";

import { AUTH_BASE_PATH } from "./constants.js";

export type AuthAction =
  | { kind: "plain" | "signOut" | "deleteAccount" }
  | { kind: "email"; email: string }
  | { kind: "reset" | "verify"; token: string };

interface AuthInput {
  body?: object;
  action?: AuthAction;
  provider?: AuthOAuthProvider;
}

export type AuthOperation = (
  { method: "GET"; query: z.ZodType } | { method: "POST"; body: z.ZodType }
) & {
  path: string;
  feature?: "email" | "oauth";
  cookies?: true;
  expectedAccount?: typeof expectedAccountIdSchema | typeof expectedAccountSchema;
  rateLimit?: { window: number; max: number };
  input: z.ZodType<AuthInput>;
  response: z.ZodType | "callback";
};

const sessionResponse = z
  .object({
    user: authSessionResponseSchema.unwrap().shape.user,
    session: z
      .object({ id: z.uuid(), expiresAt: z.iso.datetime() })
      .transform(({ id, expiresAt }) => ({
        expiresAt,
        // The random session UUID survives renewal. Only its purpose-specific digest leaves the API.
        generation: createHash("sha256")
          .update(`neurochess:session-generation:${id}`)
          .digest("hex"),
      })),
  })
  .nullable()
  .pipe(authSessionResponseSchema);
const statusResponse = z.object({ status: z.literal(true) });
const userSchema = z.object({ id: z.uuid() });
const accepted = () => ({ status: "accepted" as const, message: authEmailAcceptedMessage });
const success = () => ({ success: true as const });
const acceptedStatus = statusResponse.transform(accepted).pipe(authAcceptedResponseSchema);

function post<T extends object>(
  body: z.ZodType<T>,
  prepare: (body: T) => AuthInput = (body) => ({ body }),
) {
  return {
    method: "POST",
    body,
    input: z.object({ query: authEmptyRequestSchema, body }).transform(({ body }) => prepare(body)),
  } as const;
}

function get<T extends object>(query: z.ZodType<T>, prepare: (query: T) => AuthInput = () => ({})) {
  return {
    method: "GET",
    query,
    input: z.object({ query }).transform(({ query }) => prepare(query)),
  } as const;
}

function lockByEmail(body: { email: string }): AuthInput {
  return { body, action: { kind: "email", email: body.email } };
}

export const authOperations = {
  session: {
    path: "/get-session",
    ...get(authEmptyRequestSchema),
    cookies: true,
    rateLimit: { window: 1, max: 60 },
    response: sessionResponse,
  },
  signOut: {
    path: "/sign-out",
    ...post(authEmptyRequestSchema, (body) => ({ body, action: { kind: "signOut" } })),
    cookies: true,
    expectedAccount: expectedAccountSchema,
    response: authSignOutResponseSchema,
  },
  deleteAccount: {
    path: "/delete-account",
    ...post(authDeleteAccountRequestSchema, (body) => ({
      body,
      action: { kind: "deleteAccount" },
    })),
    cookies: true,
    expectedAccount: expectedAccountIdSchema,
    rateLimit: { window: 60, max: 3 },
    response: authSignOutResponseSchema,
  },
  register: {
    path: "/sign-up/email",
    ...post(authRegistrationRequestSchema, (body) => ({ body: { ...body, name: "" } })),
    feature: "email",
    rateLimit: { window: 60, max: 3 },
    response: z
      .object({ token: z.null(), user: userSchema })
      .transform(accepted)
      .pipe(authAcceptedResponseSchema),
  },
  signIn: {
    path: "/sign-in/email",
    ...post(authSignInRequestSchema, lockByEmail),
    feature: "email",
    rateLimit: { window: 60, max: 10 },
    response: z
      .object({ token: z.string().min(1), user: userSchema })
      .transform(success)
      .pipe(authSuccessResponseSchema),
  },
  resend: {
    path: "/send-verification-email",
    ...post(authEmailRequestSchema),
    feature: "email",
    rateLimit: { window: 60, max: 3 },
    response: acceptedStatus,
  },
  verify: {
    path: "/verify-email",
    ...get(authVerificationQuerySchema, ({ token }) => ({ action: { kind: "verify", token } })),
    feature: "email",
    response: statusResponse,
  },
  requestReset: {
    path: "/request-password-reset",
    ...post(authEmailRequestSchema, lockByEmail),
    feature: "email",
    rateLimit: { window: 60, max: 3 },
    response: acceptedStatus,
  },
  reset: {
    path: "/reset-password",
    ...post(authResetPasswordRequestSchema, (body) => ({
      body,
      action: { kind: "reset", token: body.token },
    })),
    feature: "email",
    rateLimit: { window: 60, max: 10 },
    response: statusResponse.transform(success).pipe(authSuccessResponseSchema),
  },
  social: {
    path: "/sign-in/social",
    ...post(authOAuthSignInRequestSchema, (body) => ({ body, provider: body.provider })),
    feature: "oauth",
    rateLimit: { window: 60, max: 10 },
    response: authOAuthSignInResponseSchema.strip(),
  },
  callback: {
    path: "/callback/*",
    ...get(authOAuthCallbackQuerySchema),
    feature: "oauth",
    cookies: true,
    rateLimit: { window: 60, max: 30 },
    response: "callback",
  },
} as const satisfies Record<string, AuthOperation>;

export function authRoutes(options: {
  emailEnabled?: boolean;
  oauthProviders?: readonly AuthOAuthProvider[];
}) {
  const routes = new Map<string, AuthOperation>();
  const providers = options.oauthProviders ?? [];
  for (const operation of Object.values<AuthOperation>(authOperations)) {
    if (operation.feature === "email" && !options.emailEnabled) continue;
    if (operation.feature === "oauth" && !providers.length) continue;
    const paths =
      operation === authOperations.callback
        ? authOAuthProviderSchema.options
            .filter((provider) => providers.includes(provider))
            .map((provider) => operation.path.replace("*", provider))
        : [operation.path];
    for (const path of paths) routes.set(`${operation.method} ${AUTH_BASE_PATH}${path}`, operation);
  }
  return routes;
}

export const authRateLimits = Object.fromEntries(
  Object.values<AuthOperation>(authOperations).flatMap(({ path, rateLimit }) =>
    rateLimit ? [[path, rateLimit] as const] : [],
  ),
);
