import { aiErrorResponseSchema, type AiRequestErrorCode } from "@neurochess/contracts";

import { ApiFailure, RequestFailure, type ResponseMetadata } from "./errors.js";
import { snapshotFor } from "./game-validation.js";
import { identityOptions, type TransportOptions } from "./identity.js";
import { apiOrigin, createHttpRequest } from "./transport/http.js";

export class AiRequestFailure extends RequestFailure {
  constructor(
    readonly code: AiRequestErrorCode | "AI_KEY_REQUIRED",
    metadata?: ResponseMetadata,
  ) {
    super(code === "AI_KEY_REQUIRED" ? "local" : "api", code, metadata);
    this.name = "AiRequestFailure";
  }
}

export function createGameRequest(apiBaseUrl: string, options: TransportOptions) {
  const { identity } = options;
  return createHttpRequest({
    baseUrl: apiOrigin(apiBaseUrl, () => new ApiFailure("malformed")),
    ...identityOptions(options),
    errors: {
      schema: aiErrorResponseSchema,
      failure: (kind) => new ApiFailure(kind),
      isFailure: (error): error is ApiFailure | AiRequestFailure =>
        error instanceof ApiFailure || error instanceof AiRequestFailure,
      fromResponse(error, gameId: string | undefined, metadata) {
        if (error.code === "UNAUTHORIZED" || error.code === "PROFILE_REQUIRED") identity?.lost?.();
        if (!("message" in error)) return new AiRequestFailure(error.code, metadata);
        return new ApiFailure("api", error.code, {
          metadata,
          currentSnapshot:
            error.code === "GAME_CONFLICT"
              ? snapshotFor(error.currentSnapshot, gameId?.toLowerCase())
              : undefined,
        });
      },
    },
  });
}
