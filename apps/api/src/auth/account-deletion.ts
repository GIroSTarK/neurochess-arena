import { AccountDeletionSessionError, type AuthAccountActions } from "@neurochess/database";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, sensitiveSessionMiddleware } from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";

import { authOperations } from "./operations.js";

export function accountDeletion(actions?: AuthAccountActions): BetterAuthPlugin {
  return {
    id: "arena-account-deletion",
    endpoints: {
      deleteAccount: createAuthEndpoint(
        authOperations.deleteAccount.path,
        {
          method: authOperations.deleteAccount.method,
          body: authOperations.deleteAccount.body,
          use: [sensitiveSessionMiddleware],
        },
        async (context) => {
          if (!actions) throw new APIError("UNAUTHORIZED", { code: "AUTH_UNAUTHORIZED" });

          try {
            await actions.deleteAccount(context.context.session.session.id, 5 * 60);
          } catch (error) {
            if (error instanceof AccountDeletionSessionError) {
              throw new APIError(
                error.code === "AUTH_REAUTH_REQUIRED" ? "FORBIDDEN" : "UNAUTHORIZED",
                { code: error.code },
              );
            }

            throw error;
          }

          deleteSessionCookie(context);

          return context.json({ success: true });
        },
      ),
    },
  };
}
