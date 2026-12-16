import { ApiFailure, IdentityVerificationFailure, RequestRateLimitFailure } from "./errors.js";

export type VerifyIdentity = (signal: AbortSignal) => Promise<void>;

export interface PublicIdentity {
  readonly intent: "account" | "guest";
  readonly expectedAccount?: string;
  readonly signal: AbortSignal;
  verify(this: void, signal?: AbortSignal): Promise<void>;
  lost?(): void;
}

// A verifier may share its session read across operations. Stop waiting even if it ignores the signal.
export async function waitForVerification(
  verify: VerifyIdentity,
  signal: AbortSignal,
  phase: IdentityVerificationFailure["phase"],
) {
  function checkCancellation() {
    if (signal.aborted) throw new ApiFailure("cancelled");
  }
  checkCancellation();
  const interrupted = Promise.withResolvers<void>();
  const stop = () => interrupted.resolve();
  signal.addEventListener("abort", stop, { once: true });
  try {
    await Promise.race([verify(signal), interrupted.promise]);
  } catch (error) {
    checkCancellation();
    // The verifier's status, request ID and private payload belong to a different operation.
    const seconds = error instanceof RequestRateLimitFailure ? error.retryAfterSeconds : 0;
    throw new IdentityVerificationFailure(
      phase,
      Number.isInteger(seconds) && seconds >= 1 && seconds <= 3600 ? seconds : undefined,
    );
  } finally {
    signal.removeEventListener("abort", stop);
  }
  checkCancellation();
}

export interface TransportOptions {
  readonly fetch?: typeof fetch;
  readonly identity?: PublicIdentity;
}

export function identityOptions({ identity, fetch }: TransportOptions) {
  return {
    ...(fetch ? { fetch } : {}),
    headers: {
      "x-neurochess-identity": identity?.intent ?? "guest",
      ...(identity?.intent === "account" && !identity.expectedAccount
        ? {}
        : { "x-neurochess-expected-account": identity?.expectedAccount ?? "guest" }),
    },
    ...(identity
      ? {
          signal: identity.signal,
          beforeRequest: identity.verify,
          afterResponse: identity.verify,
        }
      : {}),
  };
}
