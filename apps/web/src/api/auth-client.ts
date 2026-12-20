import {
  type AccountErrorCode,
  AccountFailure,
  createClient,
  RequestRateLimitFailure,
} from "@neurochess/client";
import type { ProfileUpdateRequest } from "@neurochess/contracts";

export { AccountFailure, type AccountErrorCode };

export function accountError(error: unknown): AccountErrorCode {
  if (error instanceof RequestRateLimitFailure) return "AUTH_RATE_LIMITED";
  return error instanceof AccountFailure ? error.code : "AUTH_UNAVAILABLE";
}

export function createAuthApi(origin: string, options: { fetch?: typeof fetch } = {}) {
  // Session observation precedes a verified identity. Exit actions deliberately
  // outlive the identity they invalidate, but keep the displayed account ID.
  const client = (signal: AbortSignal, expectedIdentity: string) =>
    createClient({ origin, signal, expectedIdentity, ...options });
  const { session, signIn, register, resend, forgot, reset, social } = client(
    new AbortController().signal,
    "guest",
  ).auth;
  return {
    session,
    signIn,
    register,
    resend,
    forgot,
    reset,
    social,
    profile: (signal: AbortSignal, account: string) => client(signal, account).profiles.get(),
    saveProfile(
      value: ProfileUpdateRequest,
      onboarding: boolean,
      signal: AbortSignal,
      account: string,
    ) {
      const { profiles } = client(signal, account);
      if (!onboarding) return profiles.update(value);
      if (value.username === undefined) throw new AccountFailure("AUTH_INVALID_REQUEST");
      return profiles.onboard({ ...value, username: value.username });
    },
    signOut: (signal: AbortSignal, account: string) => client(signal, account).auth.signOut(),
    deleteAccount: (signal: AbortSignal, account: string) =>
      client(signal, account).auth.deleteAccount(),
  };
}

export type AuthApi = ReturnType<typeof createAuthApi>;
