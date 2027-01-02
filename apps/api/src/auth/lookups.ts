import type { AuthContext } from "better-auth";

// Hooks must use their transaction's context. Before taking the user lock the
// service has only the base instance. Keep both access paths and Better Auth's
// reset identifier format here so upgrades can be checked in one place.
type Context = Pick<AuthContext, "internalAdapter">;
type Source = Context | { $context: Promise<Context> };

async function adapter(source: Source) {
  return ("$context" in source ? await source.$context : source).internalAdapter;
}

export async function accountIdByEmail(source: Source, email: string) {
  const store = await adapter(source);

  return (await store.findUserByEmail(email))?.user.id;
}

export async function resetAccountId(source: Source, token: string) {
  const store = await adapter(source);

  return (await store.findVerificationValue(`reset-password:${token}`))?.value;
}

export async function isOAuthOnlyEmail(context: Context, email: string) {
  const found = await context.internalAdapter.findUserByEmail(email, { includeAccounts: true });

  return found !== null && !found.accounts.some((account) => account.providerId === "credential");
}

export async function isOAuthOnlyReset(context: Context, token: string) {
  const userId = await resetAccountId(context, token);

  return userId !== undefined && !(await context.internalAdapter.findCredentialAccount(userId));
}
