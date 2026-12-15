import type { GameErrorCode, GameSnapshot, RoomErrorCode } from "@neurochess/contracts";

export type ApiFailureKind =
  "api" | "local" | "network" | "timeout" | "malformed" | "cancelled" | "rate_limited";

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

export class ApiFailure extends RequestFailure {
  constructor(
    kind: ApiFailureKind,
    readonly code?: GameErrorCode | "RATE_LIMITED",
    readonly currentSnapshot?: GameSnapshot,
    metadata?: ResponseMetadata,
  ) {
    super(kind, kind, metadata);
    this.name = "ApiFailure";
  }
}

export class RoomFailure extends RequestFailure {
  constructor(
    kind: ApiFailureKind,
    readonly code?: GameErrorCode | RoomErrorCode,
    metadata?: ResponseMetadata,
  ) {
    super(kind, kind, metadata);
    this.name = "RoomFailure";
  }
}

export class RequestRateLimitFailure extends ApiFailure {
  constructor(
    readonly retryAfterSeconds: number,
    requestId?: string,
  ) {
    super("rate_limited", "RATE_LIMITED", undefined, { status: 429, requestId });
  }
}
