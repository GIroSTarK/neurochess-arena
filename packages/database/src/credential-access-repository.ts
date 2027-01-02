import { and, eq } from "drizzle-orm";

import type { SelectExecutor } from "./client.js";
import type { CredentialReference } from "./credential-repository.js";
import { providerCredentials } from "./schema/credentials.js";

export type StoredCredentialEnvelope = Pick<
  typeof providerCredentials.$inferSelect,
  "version" | "keyId" | "nonce" | "authTag" | "ciphertext"
>;

export interface CredentialReader {
  getProviderCredential(
    userId: string,
    provider: string,
    reference: CredentialReference,
  ): Promise<StoredCredentialEnvelope | undefined>;
}

export function credentialReaderFor(db: SelectExecutor): CredentialReader {
  return {
    async getProviderCredential(userId, provider, reference) {
      const [record] = await db
        .select({
          version: providerCredentials.version,
          keyId: providerCredentials.keyId,
          nonce: providerCredentials.nonce,
          authTag: providerCredentials.authTag,
          ciphertext: providerCredentials.ciphertext,
        })
        .from(providerCredentials)
        .where(
          and(
            eq(providerCredentials.userId, userId),
            eq(providerCredentials.id, reference.credentialId),
            eq(providerCredentials.generation, reference.credentialGeneration),
            eq(providerCredentials.provider, provider),
          ),
        );

      return record;
    },
  };
}
