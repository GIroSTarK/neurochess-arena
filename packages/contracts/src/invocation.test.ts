import { describe, expect, it } from "vitest";

import { aiTurnRecordSchema, gameInvocationsSchema, modelInvocationSchema } from "./invocation.js";

const id = "00000000-0000-4000-8000-000000000001";
const accepted = {
  id,
  attemptNumber: 1,
  commandId: id,
  expectedVersion: 0,
  provider: "openai",
  modelId: "fixture",
  effectiveParameters: {},
  outcome: "accepted",
  error: null,
  durationMs: 12,
  timing: { catalogMs: 7, inferenceMs: 0, turnElapsedMs: 12 },
  usage: null,
  commentary: null,
  billing: null,
  cost: { status: "unavailable", reason: "model_price_unknown" },
};
const unknown = {
  ...accepted,
  outcome: "in_flight",
  durationMs: null,
  timing: null,
  cost: { status: "unavailable", reason: "dispatch_unknown" },
};

describe("private normalized invocation contracts", () => {
  it.each(["timing", "billing", "cost"] as const)(
    "requires the %s field on every attempt",
    (key) => {
      const attempt = { ...accepted };
      Reflect.deleteProperty(attempt, key);
      expect(modelInvocationSchema.safeParse(attempt).success).toBe(false);
    },
  );

  it("preserves timing, accepted move and pending-attempt checks in the full report", () => {
    const { timing } = accepted;
    const turn = {
      id,
      ply: 1,
      color: "white",
      invalidOutputCount: 0,
      acceptedMovePly: 1,
      attempts: [{ ...accepted, timing }],
    };
    const report = { gameId: id, version: 1, pauseReason: null, turns: [turn] };
    expect(gameInvocationsSchema.parse(report)).toEqual(report);

    for (const invalid of [
      { ...turn, acceptedMovePly: null },
      { ...turn, acceptedMovePly: null, attempts: [{ ...unknown, timing }] },
      { ...turn, attempts: [{ ...accepted, timing, apiKey: "secret" }] },
    ]) {
      expect(gameInvocationsSchema.safeParse({ ...report, turns: [invalid] }).success).toBe(false);
    }
  });

  it.each([
    { outcome: "accepted", error: null },
    { outcome: "model_invalid", error: { code: "model_invalid", reason: "illegal_move" } },
    { outcome: "provider_error", error: { code: "provider_quota" } },
    { outcome: "discarded", error: null },
  ])("requires elapsed time for $outcome even without HTTP measurements", (result) => {
    const attempt = { ...accepted, ...result };
    const timing = { catalogMs: null, inferenceMs: null, turnElapsedMs: 0 };
    expect(modelInvocationSchema.safeParse({ ...attempt, timing }).success).toBe(true);
    expect(modelInvocationSchema.safeParse({ ...attempt, timing: null }).success).toBe(false);
  });

  it("keeps absent, partially known and zero usage distinct", () => {
    for (const usage of [
      null,
      { inputTokens: null, outputTokens: null, totalTokens: null },
      { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      { inputTokens: 7, outputTokens: null, totalTokens: null },
    ]) {
      expect(modelInvocationSchema.parse({ ...accepted, usage }).usage).toEqual(usage);
    }
  });

  it("accepts pending/interrupted attempts with unknown measurements and discarded safe errors", () => {
    for (const attempt of [
      unknown,
      { ...unknown, outcome: "interrupted" },
      { ...accepted, outcome: "discarded", error: { code: "provider_quota" } },
    ]) {
      expect(modelInvocationSchema.parse(attempt)).toEqual(attempt);
    }
  });

  it("rejects secret-bearing fields, malformed usage and inconsistent outcome metadata", () => {
    for (const attempt of [
      { ...accepted, apiKey: "secret" },
      { ...accepted, prompt: "prompt" },
      { ...accepted, rawResponse: {} },
      { ...accepted, effectiveParameters: { apiKey: "secret" } },
      { ...accepted, provider: "mock" },
      { ...accepted, error: { code: "provider_auth", message: "secret" } },
      {
        ...accepted,
        outcome: "provider_error",
        error: { code: "model_invalid", reason: "illegal_move" },
      },
      { ...accepted, outcome: "model_invalid", error: { code: "provider_timeout" } },
      { ...accepted, outcome: "discarded", commentary: "unaccepted commentary" },
      { ...accepted, durationMs: null },
      { ...accepted, durationMs: -1 },
      { ...accepted, cost: { status: "unavailable", reason: "invented" } },
      { ...accepted, usage: { inputTokens: -1, outputTokens: null, totalTokens: null } },
      { ...accepted, attemptNumber: 0 },
      { ...accepted, expectedVersion: -1 },
      { ...unknown, usage: { inputTokens: 0, outputTokens: null, totalTokens: null } },
    ]) {
      expect(modelInvocationSchema.safeParse(attempt).success).toBe(false);
    }
  });

  it("checks logical-turn counters, attempt sequence and accepted move association", () => {
    const turn = {
      id,
      ply: 1,
      color: "white",
      invalidOutputCount: 0,
      acceptedMovePly: 1,
      attempts: [accepted],
    };
    expect(aiTurnRecordSchema.parse(turn)).toEqual(turn);

    for (const invalid of [
      { ...turn, invalidOutputCount: 1 },
      { ...turn, invalidOutputCount: 4 },
      { ...turn, acceptedMovePly: null },
      { ...turn, acceptedMovePly: 2 },
      { ...turn, color: "black" },
      { ...turn, attempts: [accepted, accepted] },
      { ...turn, attempts: [{ ...accepted, attemptNumber: 2 }] },
    ]) {
      expect(aiTurnRecordSchema.safeParse(invalid).success).toBe(false);
    }
  });
});
