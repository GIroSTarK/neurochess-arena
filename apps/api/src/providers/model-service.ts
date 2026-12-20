import type { AiProvider, ModelDiscoveryResult } from "@neurochess/contracts";
import type {
  CredentialReader,
  IdentityTransaction,
  RunGameTransaction,
} from "@neurochess/database";

import type { CredentialCipher } from "../credentials/crypto.js";
import {
  createProviderCredentialAccess,
  credentialFailure,
  type ProviderOperationAccess,
} from "../credentials/provider-access.js";
import type { AiAdapters } from "../games/ai-turn.js";
import { GameRequestError } from "../games/errors.js";
import type { Principal } from "../identity/principal.js";
import { lockPrincipal, requireActivePrincipal } from "../identity/validity.js";
import type { Operations } from "../monitoring/operations.js";

import { discoverModels } from "./discovery.js";
import { ProviderRequestTimer } from "./transport.js";

export type ProviderModelService = (
  principal: Principal,
  provider: AiProvider,
  access: ProviderOperationAccess,
) => Promise<ModelDiscoveryResult>;

type ModelDiscoveryTransaction = IdentityTransaction & CredentialReader;

export function createProviderModelService(
  repository: { write: RunGameTransaction<ModelDiscoveryTransaction> },
  options: {
    readonly aiAdapters: AiAdapters;
    readonly credentialCipher?: Pick<CredentialCipher, "decrypt">;
    readonly operations?: Operations;
  },
): ProviderModelService {
  const adapters = { ...options.aiAdapters };
  const useCredential = createProviderCredentialAccess<IdentityTransaction>(
    repository,
    options.credentialCipher,
  );

  return async (principal, provider, access) => {
    const adapter = adapters[provider];
    const authorize = async (tx: IdentityTransaction) => {
      if (!(await lockPrincipal(tx, principal))) throw new GameRequestError("UNAUTHORIZED");
    };
    const authorization = {
      lock: authorize,
      checkValidity: (tx: IdentityTransaction) => requireActivePrincipal(tx, principal),
    };
    const result = await useCredential(principal, provider, access, authorization, (resolved) =>
      discoverModels(
        adapter?.provider === provider ? adapter : undefined,
        { ...resolved, requestTimer: new ProviderRequestTimer(options.operations) },
        options.operations,
      ),
    );
    await repository.write(authorize);
    return result ?? credentialFailure;
  };
}
