import { describe, expect, it } from "vitest";

import {
  failures,
  guestFrame,
  initialGame,
  pausedGame,
  quotaFailure,
  quotaTelemetry,
} from "../../../test/api-responses.js";

import {
  aiErrorResponseSchema,
  gameErrorResponseSchema,
  gameInvocationsSchema,
  gameSnapshotSchema,
  modelDiscoveryResultSchema,
  rateLimitResponseSchema,
  roomServerMessageSchema,
} from "./index.js";

describe("browser response examples", () => {
  it("preserves the public wire shapes including provider pauses and private room frames", () => {
    for (const [schema, value] of [
      [gameSnapshotSchema, initialGame],
      [gameSnapshotSchema, pausedGame],
      [modelDiscoveryResultSchema, quotaFailure],
      [gameInvocationsSchema, quotaTelemetry],
      [roomServerMessageSchema, guestFrame],
      [rateLimitResponseSchema, failures.limited],
      [aiErrorResponseSchema, failures.controller],
      [gameErrorResponseSchema, failures.conflict],
    ] as const) {
      expect(schema.parse(value)).toStrictEqual(value);
    }
  });

  it("requires the conflict snapshot and rejects it on other errors", () => {
    expect(
      gameErrorResponseSchema.safeParse({ ...failures.conflict, currentSnapshot: undefined })
        .success,
    ).toBe(false);

    for (const value of [
      failures.unauthorized,
      failures.forbidden,
      failures.missing,
      failures.illegal,
    ]) {
      expect(gameErrorResponseSchema.parse(value)).toEqual(value);
      expect(
        aiErrorResponseSchema.safeParse({ ...value, currentSnapshot: pausedGame }).success,
      ).toBe(false);
    }

    expect(
      aiErrorResponseSchema.safeParse({ ...failures.controller, currentSnapshot: pausedGame })
        .success,
    ).toBe(false);
    expect(
      rateLimitResponseSchema.safeParse({ ...failures.limited, currentSnapshot: pausedGame })
        .success,
    ).toBe(false);
  });

  it("rejects private additions inside nested frames and provider results", () => {
    expect(
      roomServerMessageSchema.safeParse({
        ...guestFrame,
        room: { ...guestFrame.room, invitation: "unexpected" },
      }).success,
    ).toBe(false);
    expect(
      modelDiscoveryResultSchema.safeParse({
        ...quotaFailure,
        error: { ...quotaFailure.error, upstreamBody: "unexpected" },
      }).success,
    ).toBe(false);
    const telemetry = structuredClone(quotaTelemetry);
    Object.assign(telemetry.turns[0]!.attempts[0]!, { apiKey: "unexpected" });
    expect(gameInvocationsSchema.safeParse(telemetry).success).toBe(false);
  });
});
