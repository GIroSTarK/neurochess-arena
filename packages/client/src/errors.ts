import type { GameErrorCode, GameSnapshot, RoomErrorCode } from "@neurochess/contracts";

export type ApiFailureKind =
  | "api"
  | "local"
  | "network"
  | "timeout"
  | "malformed"
  | "cancelled"
  | "rate_limited"
  | "verification";

export interface ResponseMetadata {
  readonly status: number;
  readonly requestId: string | undefined;
}

export class RequestFailure extends Error {
  readonly status: number | undefined;
  readonly requestId: string | undefined;

  constructor(
    readonly kind: ApiFailureKind,
    message: string,
    metadata?: ResponseMetadata,
  ) {
    super(message);
    this.status = metadata?.status;
    // Only Fastify's process-local base-36 counter is a diagnostic identifier.
    const id = metadata?.requestId;
    this.requestId = id && /^req-[0-9a-z]{1,6}$/.test(id) ? id : undefined;
  }
}

export interface GameFailureOptions {
  readonly metadata?: ResponseMetadata;
  readonly currentSnapshot?: GameSnapshot | undefined;
}

export class ApiFailure extends RequestFailure {
  readonly currentSnapshot: GameSnapshot | undefined;

  constructor(
    kind: ApiFailureKind,
    readonly code?: GameErrorCode | "RATE_LIMITED",
    { metadata, currentSnapshot }: GameFailureOptions = {},
  ) {
    super(kind, kind, metadata);
    this.currentSnapshot = currentSnapshot;
    this.name = "ApiFailure";
  }
}

export class RoomFailure extends RequestFailure {
  readonly currentSnapshot: GameSnapshot | undefined;

  constructor(
    kind: ApiFailureKind,
    readonly code?: GameErrorCode | RoomErrorCode,
    { metadata, currentSnapshot }: GameFailureOptions = {},
  ) {
    super(kind, kind, metadata);
    this.currentSnapshot = currentSnapshot;
    this.name = "RoomFailure";
  }
}

export class RequestRateLimitFailure extends ApiFailure {
  constructor(
    readonly retryAfterSeconds: number,
    requestId?: string,
  ) {
    super("rate_limited", "RATE_LIMITED", { metadata: { status: 429, requestId } });
  }
}

export class IdentityVerificationFailure extends RequestFailure {
  constructor(
    readonly phase: "beforeRequest" | "afterResponse",
    readonly retryAfterSeconds?: number,
  ) {
    super("verification", "verification");
    this.name = "IdentityVerificationFailure";
  }
}
