import {
  credentialClearRequestSchema,
  credentialDeletedResponseSchema,
  type CredentialErrorCode,
  credentialErrorResponseSchema,
  credentialListResponseSchema,
  credentialMetadataSchema,
  credentialRevokeRequestSchema,
  type CredentialSaveRequest,
  credentialSaveRequestSchema,
} from "@neurochess/contracts";
import type { z } from "zod";

import { RequestFailure, RequestRateLimitFailure, type ResponseMetadata } from "./errors.js";
import type { PublicIdentity } from "./identity.js";
import { apiOrigin, createHttpRequest, type HttpFailureKind, validated } from "./transport/http.js";

export class CredentialFailure extends RequestFailure {
  constructor(
    readonly code: CredentialErrorCode | "cancelled" | "RATE_LIMITED" | "INVALID_REQUEST",
    kind: HttpFailureKind | "api" | "local" = code === "cancelled" ? "cancelled" : "local",
    metadata?: ResponseMetadata,
  ) {
    super(kind, code, metadata);
  }
}
export function credentialError(error: unknown): CredentialFailure["code"] {
  if (error instanceof RequestRateLimitFailure) return "RATE_LIMITED";
  return error instanceof CredentialFailure ? error.code : "CREDENTIAL_UNAVAILABLE";
}

export function createCredentialApi(
  apiBaseUrl: string,
  identity: PublicIdentity,
  fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
) {
  const request = createHttpRequest({
    baseUrl: apiOrigin(apiBaseUrl, () => new CredentialFailure("CREDENTIAL_INVALID_REQUEST")),
    fetch: fetcher,
    signal: identity.signal,
    headers: identity.expectedAccount
      ? { "x-neurochess-expected-account": identity.expectedAccount }
      : {},
    checkAccess() {
      if (
        identity.intent !== "account" ||
        !identity.expectedAccount ||
        identity.expectedAccount === "guest"
      ) {
        throw new CredentialFailure("CREDENTIAL_UNAUTHORIZED");
      }
    },
    beforeRequest: identity.verify,
    afterResponse: identity.verify,
    timeoutAfterPreparation: true,
    errors: {
      schema: credentialErrorResponseSchema,
      failure: (kind) =>
        new CredentialFailure(kind === "cancelled" ? "cancelled" : "CREDENTIAL_UNAVAILABLE", kind),
      isFailure: (error): error is CredentialFailure => error instanceof CredentialFailure,
      fromResponse(error, _, metadata) {
        if (error.code === "CREDENTIAL_UNAUTHORIZED") identity.lost?.();
        return new CredentialFailure(error.code, "api", metadata);
      },
    },
  });
  function input<T>(schema: z.ZodType<T>, value: unknown): T {
    return validated(schema, value, () => new CredentialFailure("CREDENTIAL_INVALID_REQUEST"));
  }
  return {
    signal: identity.signal,
    async list(this: void, signal: AbortSignal) {
      const result = await request("/credentials", credentialListResponseSchema, signal);
      const ids = new Set(result.credentials.map((row) => row.credentialId.toLowerCase()));
      if (ids.size !== result.credentials.length) {
        throw new CredentialFailure("CREDENTIAL_UNAVAILABLE", "malformed");
      }
      return result;
    },
    async save(this: void, value: CredentialSaveRequest, signal: AbortSignal) {
      const body = input(credentialSaveRequestSchema, value);
      const row = await request("/credentials", credentialMetadataSchema, signal, body, {
        successStatus: 201,
      });
      if (
        row.credentialId !== body.credentialId.toLowerCase() ||
        row.provider !== body.provider ||
        row.label !== body.label
      ) {
        throw new CredentialFailure("CREDENTIAL_UNAVAILABLE", "malformed");
      }
      return row;
    },
    revoke: (credentialId: string, signal: AbortSignal) =>
      request(
        "/credentials/revoke",
        credentialDeletedResponseSchema,
        signal,
        input(credentialRevokeRequestSchema, { credentialId }),
      ),
    clear: (signal: AbortSignal) =>
      request(
        "/credentials/clear",
        credentialDeletedResponseSchema,
        signal,
        input(credentialClearRequestSchema, { confirm: true }),
      ),
  };
}
export type CredentialApi = ReturnType<typeof createCredentialApi>;
