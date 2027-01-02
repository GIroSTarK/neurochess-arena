import { AsyncLocalStorage } from "node:async_hooks";

import type { AuthOAuthProvider } from "@neurochess/contracts";
import {
  AccountDeletionSessionError,
  type AuthAccountActions,
  AuthAccountUnavailableError,
  cleanupSharedRooms,
  createAuthDatabaseAdapter,
  type DatabaseConnection,
  pruneAuthRateLimits,
  withAuthUserLock,
} from "@neurochess/database";
import { betterAuth } from "better-auth/minimal";
import { z } from "zod";

import { abortSharedGame } from "../games/account-deletion.js";
import { cleanupAfterCommit } from "../games/shared-room-cleanup.js";
import type { AccountPrincipal } from "../identity/principal.js";
import type { RoomEvents } from "../realtime/room-events.js";

import { accountDeletion } from "./account-deletion.js";
import type { AuthEmail, AuthEmailSender } from "./email.js";
import { accountIdByEmail, resetAccountId } from "./lookups.js";
import type { AuthAction } from "./operations.js";
import { type AuthEnvironment, authOptions } from "./options.js";
import { verificationIdentity } from "./verification.js";

export interface AuthInvocation {
  readonly request: Request;
  readonly action: AuthAction;
}

export interface AccountAuth {
  readonly baseURL: string;
  readonly emailEnabled?: boolean;
  readonly oauthProviders?: readonly AuthOAuthProvider[];
  handle(
    input: AuthInvocation,
    onEmailDeliveryFailure?: () => void,
    onCleanupFailure?: () => void,
  ): Promise<Response>;
  resolve(headers: Headers): Promise<AccountPrincipal | null>;
  close?(): Promise<void>;
}

export function createAccountAuth(
  database: DatabaseConnection,
  environment: AuthEnvironment,
  sender?: AuthEmailSender,
  roomEvents?: RoomEvents,
): AccountAuth {
  const delivery = new AsyncLocalStorage<AuthEmail[]>();
  const pendingDeliveries = new Set<Promise<void>>();
  const bufferedSender: AuthEmailSender | undefined = sender
    ? {
        async send(message) {
          const pending = delivery.getStore();
          if (!pending) throw new Error("Authentication delivery scope is unavailable");
          pending.push(message);
        },
      }
    : undefined;
  const options = authOptions(environment, bufferedSender);
  const longestRateWindowMs =
    Math.max(
      options.rateLimit.window,
      ...Object.values(options.rateLimit.customRules).map((rule) => rule.window),
    ) * 1000;
  let pruneAfter = 0;
  let pruning: Promise<void> | undefined;
  async function pruneCounters() {
    if (Date.now() < pruneAfter) return;
    // The library prunes on reused windows; new-IP churn must also reclaim old rows.
    pruning ??= pruneAuthRateLimits(database, Date.now() - longestRateWindowMs)
      .then(() => {
        pruneAfter = Date.now() + 60_000;
      })
      .finally(() => {
        pruning = undefined;
      });
    await pruning;
  }
  const createAuth = (
    adapter: ReturnType<typeof createAuthDatabaseAdapter>,
    actions?: AuthAccountActions,
  ) =>
    betterAuth({
      ...options,
      session: { ...options.session, ...(actions ? { disableSessionRefresh: true } : {}) },
      plugins: [...options.plugins, accountDeletion(actions)],
      database: adapter,
    });
  const auth = createAuth(createAuthDatabaseAdapter(database));
  const getSession = (headers: Headers) =>
    auth.api.getSession({
      headers,
      query: { disableCookieCache: true, disableRefresh: true },
    });

  async function resolveLockUserId({ action, request }: AuthInvocation) {
    switch (action.kind) {
      case "verify":
        return (await verificationIdentity(action.token, environment.BETTER_AUTH_SECRET))
          ?.accountId;
      case "signOut":
      case "deleteAccount":
        return (await getSession(request.headers))?.user.id;
      case "email":
        return accountIdByEmail(auth, action.email);
      case "reset":
        return resetAccountId(auth, action.token);
      case "plain":
        return undefined;
    }
  }

  async function handleRequest(
    input: AuthInvocation,
    onCleanupFailure?: () => void,
  ): Promise<Response> {
    const { request, action } = input;
    const deleting = action.kind === "deleteAccount";
    const userId = await resolveLockUserId(input);
    if (!userId) return auth.handler(request);

    try {
      const response = await withAuthUserLock(
        database,
        z.uuid().parse(userId),
        async (adapter, actions) => {
          const response = await createAuth(adapter, deleting ? actions : undefined).handler(
            request,
          );

          // The library converts adapter errors into responses. Roll back password,
          // token and session changes together when it reports a server failure.
          if (response.status >= 500) {
            throw new AuthTransactionFailure(response);
          }

          return response;
        },
        deleting ? { abortSharedGame } : undefined,
      );

      if (deleting && response.ok) {
        roomEvents?.publish();
        await cleanupAfterCommit(() => cleanupSharedRooms(database), onCleanupFailure);
      }

      return response;
    } catch (error) {
      if (error instanceof AuthTransactionFailure) return error.response;

      if (action.kind === "verify" && error instanceof AuthAccountUnavailableError) {
        return Response.json({ code: "INVALID_TOKEN" }, { status: 401 });
      }

      if (
        deleting &&
        (error instanceof AuthAccountUnavailableError ||
          error instanceof AccountDeletionSessionError)
      ) {
        const code =
          error instanceof AccountDeletionSessionError ? error.code : "AUTH_UNAUTHORIZED";

        return Response.json({ code }, { status: code === "AUTH_REAUTH_REQUIRED" ? 403 : 401 });
      }

      throw error;
    }
  }

  async function deliverEmails(messages: AuthEmail[], onFailure?: () => void): Promise<void> {
    try {
      for (const message of messages) await sender?.send(message);
    } catch {
      try {
        onFailure?.();
      } catch {
        // Telemetry failure must not recreate a recipient-dependent public error.
      }
    }
  }

  return {
    baseURL: environment.BETTER_AUTH_URL,
    emailEnabled: Boolean(sender),
    oauthProviders: Object.keys(options.socialProviders) as AuthOAuthProvider[],
    async handle(input, onEmailDeliveryFailure, onCleanupFailure) {
      await pruneCounters();
      const pending: AuthEmail[] = [];
      const response = await delivery.run(pending, () => handleRequest(input, onCleanupFailure));

      // Dispatch only after commit. Neither SMTP outcomes nor SMTP delays may
      // reveal which unauthenticated requests resulted in an email attempt.
      if (response.ok && sender && pending.length) {
        const task = deliverEmails(pending, onEmailDeliveryFailure);
        pendingDeliveries.add(task);
        void task.then(() => pendingDeliveries.delete(task));
      }

      // Better Auth's sign-out catches adapter deletion errors. Never acknowledge
      // revocation while the same server-side session can still authenticate.
      if (
        input.action.kind === "signOut" &&
        response.ok &&
        (await getSession(input.request.headers))
      ) {
        throw new Error("Session revocation failed");
      }

      return response;
    },
    async resolve(headers) {
      const value = await getSession(headers);

      return value
        ? {
            kind: "account",
            userId: z.uuid().parse(value.user.id),
            sessionId: z.uuid().parse(value.session.id),
          }
        : null;
    },
    async close() {
      await Promise.all(pendingDeliveries);
    },
  };
}

class AuthTransactionFailure extends Error {
  constructor(readonly response: Response) {
    super("Authentication transaction failed");
  }
}
