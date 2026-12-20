import { createClient } from "@neurochess/client";

export interface PublicIdentity {
  readonly intent: "account" | "guest";
  readonly expectedAccount: string;
  readonly signal: AbortSignal;
  verify(this: void): Promise<void>;
  lost(): void;
}

export function clientFor(
  origin: string,
  identity: PublicIdentity,
  fetch?: typeof globalThis.fetch,
) {
  return createClient({
    origin,
    expectedIdentity: identity.expectedAccount,
    signal: identity.signal,
    verify: identity.verify,
    onAccessLost: () => identity.lost(),
    ...(fetch ? { fetch } : {}),
  });
}
