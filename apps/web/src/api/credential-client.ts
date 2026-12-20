import { CredentialFailure, RequestRateLimitFailure } from "@neurochess/client";

export { CredentialFailure };

export function credentialError(error: unknown): CredentialFailure["code"] {
  if (error instanceof RequestRateLimitFailure) return "RATE_LIMITED";
  return error instanceof CredentialFailure ? error.code : "CREDENTIAL_UNAVAILABLE";
}
