import { isDeepStrictEqual } from "node:util";

import type { AiProvider, ProviderCredentialSource } from "@neurochess/contracts";
import type {
  CredentialReader,
  IdentityTransaction,
  RunGameTransaction,
  StoredCredentialEnvelope,
} from "@neurochess/database";

import type { Principal } from "../identity/principal.js";
import type { ProviderRequestAccess } from "../providers/adapter.js";

import type { CredentialCipher } from "./crypto.js";

export type ProviderOperationAccess = ProviderCredentialSource & { readonly signal: AbortSignal };
export const credentialFailure = { ok: false, error: { code: "provider_auth" } } as const;

type ScopedAccess = ProviderOperationAccess & {
  readonly generation?: StoredCredentialEnvelope | null;
};

interface ProviderAuthorization<Authority> {
  readonly lock: (tx: Authority) => Promise<unknown>;
  readonly checkValidity: (tx: Authority) => Promise<void>;
}

export async function pinTurnCredential(
  tx: CredentialReader,
  principal: Principal,
  provider: AiProvider,
  source: ProviderOperationAccess,
): Promise<ScopedAccess> {
  if ("apiKey" in source || principal.kind !== "account") return source;
  // Pin even absence under the reservation lock. A late save must not authorize this command.
  const envelope = await tx.getProviderCredential(principal.userId, source.credentialId, provider);
  return { ...source, generation: envelope ?? null };
}

export function createProviderCredentialAccess<Authority extends IdentityTransaction>(
  repository: { write: RunGameTransaction<Authority & CredentialReader> },
  cipher?: Pick<CredentialCipher, "decrypt">,
) {
  return async function useCredential<T>(
    principal: Principal,
    provider: AiProvider,
    source: ScopedAccess,
    authorization: ProviderAuthorization<Authority>,
    operation: (input: ProviderRequestAccess) => Promise<T>,
  ): Promise<T | null> {
    const authorize = async (tx: Authority & CredentialReader) => {
      await authorization.lock(tx);
      const envelope =
        "credentialId" in source && principal.kind === "account" && cipher
          ? await tx.getProviderCredential(principal.userId, source.credentialId, provider)
          : undefined;
      // Session and controller deadlines can pass while waiting for the credential.
      await authorization.checkValidity(tx);
      return envelope;
    };
    const access = await repository.write(async (tx) => {
      const envelope = await authorize(tx);
      if ("apiKey" in source) {
        return {
          apiKey: source.apiKey,
          signal: source.signal,
          beforeDispatch: async () => {
            await repository.write(authorize);
            return null;
          },
        };
      }
      if (
        principal.kind !== "account" ||
        !cipher ||
        !envelope ||
        (source.generation !== undefined && !isDeepStrictEqual(envelope, source.generation))
      ) {
        return null;
      }
      let apiKey: string;
      try {
        apiKey = cipher.decrypt(
          { userId: principal.userId, credentialId: source.credentialId, provider },
          envelope,
        );
      } catch {
        return null;
      }
      return {
        apiKey,
        signal: source.signal,
        // Pagination is another dispatch. Revoke/re-save of an ID cannot reuse this operation's key.
        beforeDispatch: () =>
          repository.write(async (next) =>
            isDeepStrictEqual(await authorize(next), envelope) ? null : credentialFailure.error,
          ),
      };
    });
    if (!access) return null;
    try {
      return await operation(access);
    } finally {
      access.apiKey = "";
    }
  };
}

export type ProviderCredentialAccess<Authority extends IdentityTransaction> = ReturnType<
  typeof createProviderCredentialAccess<Authority>
>;
