import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { verifyJWT } from "better-auth/crypto";
import { z } from "zod";

import { accountIdByEmail } from "./lookups.js";
import { authOperations } from "./operations.js";

const verificationIdentitySchema = z.object({ email: z.email(), accountId: z.uuid() });

export async function verificationIdentity(token: string, secret: string) {
  const parsed = verificationIdentitySchema.safeParse(await verifyJWT<unknown>(token, secret));

  return parsed.success ? parsed.data : undefined;
}

export function accountBoundVerification(): BetterAuthPlugin {
  return {
    id: "arena-account-bound-verification",
    hooks: {
      before: [
        {
          matcher: (context) => context.path === authOperations.verify.path,
          handler: createAuthMiddleware(async (context) => {
            const { token } = authOperations.verify.query.parse(context.query);
            const identity = await verificationIdentity(token, context.context.secret);

            if (
              !identity ||
              (await accountIdByEmail(context.context, identity.email)) !== identity.accountId
            ) {
              throw new APIError("UNAUTHORIZED", { code: "INVALID_TOKEN" });
            }
          }),
        },
      ],
    },
  };
}
