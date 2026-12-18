import { z } from "zod";

import { chessColorSchema, commandIdSchema, gameIdSchema, gameVersionSchema } from "./game.js";
import { costEstimateSchema } from "./pricing.js";
import {
  aiParametersSchema,
  aiProviderSchema,
  billingUsageSchema,
  modelIdSchema,
  providerFailureSchema,
  tokenUsageSchema,
} from "./provider.js";

export const pauseReasonHeader = "x-neurochess-pause-reason";
export const pauseReasonSchema = z.enum([
  "manual",
  "provider_error",
  "controller_expired",
  "recovery",
  "invalid_parameters",
  "execution_interrupted",
  "step",
  "unknown",
]);
export type PauseReason = z.infer<typeof pauseReasonSchema>;

export const invocationOutcomeSchema = z.enum([
  "in_flight",
  "accepted",
  "model_invalid",
  "provider_error",
  "interrupted",
  "discarded",
]);

export const modelInvocationSchema = z
  .strictObject({
    id: z.uuid(),
    attemptNumber: z.number().int().positive(),
    commandId: commandIdSchema,
    expectedVersion: gameVersionSchema,
    provider: aiProviderSchema,
    modelId: modelIdSchema,
    effectiveParameters: aiParametersSchema,
    outcome: invocationOutcomeSchema,
    error: providerFailureSchema.nullable(),
    durationMs: z.number().int().nonnegative().nullable(),
    usage: tokenUsageSchema.nullable(),
    billing: billingUsageSchema.nullable().default(null),
    cost: costEstimateSchema.default({ status: "unavailable", reason: "legacy_record" }),
    commentary: z.string().max(2000).nullable(),
  })
  .refine((attempt) => {
    if (
      attempt.cost.status === "estimated" &&
      (attempt.cost.pricing.provider !== attempt.provider ||
        attempt.cost.pricing.modelId !== attempt.modelId)
    ) {
      return false;
    }
    if (attempt.outcome === "in_flight" || attempt.outcome === "interrupted") {
      return (
        attempt.error === null &&
        attempt.durationMs === null &&
        attempt.usage === null &&
        attempt.billing === null &&
        attempt.cost.status === "unavailable" &&
        attempt.commentary === null
      );
    }
    if (attempt.durationMs === null) return false;
    if (attempt.outcome === "accepted") return attempt.error === null;
    if (attempt.commentary !== null) return false;
    if (attempt.outcome === "model_invalid") return attempt.error?.code === "model_invalid";
    if (attempt.outcome === "provider_error") {
      return attempt.error !== null && attempt.error.code !== "model_invalid";
    }
    return true;
  });

export const aiTurnRecordSchema = z
  .strictObject({
    id: z.uuid(),
    ply: z.number().int().positive(),
    color: chessColorSchema,
    invalidOutputCount: z.number().int().min(0).max(3),
    acceptedMovePly: z.number().int().positive().nullable(),
    attempts: z.array(modelInvocationSchema),
  })
  .refine(
    (turn) =>
      turn.color === (turn.ply % 2 === 1 ? "white" : "black") &&
      (turn.acceptedMovePly === null || turn.acceptedMovePly === turn.ply) &&
      (turn.acceptedMovePly === null ||
        (turn.invalidOutputCount < 3 && turn.attempts.at(-1)?.outcome === "accepted")) &&
      turn.attempts.filter((attempt) => attempt.outcome === "in_flight").length <= 1 &&
      turn.attempts.every((attempt, index) => attempt.attemptNumber === index + 1) &&
      turn.attempts.filter((attempt) => attempt.outcome === "model_invalid").length ===
        turn.invalidOutputCount &&
      turn.attempts.filter((attempt) => attempt.outcome === "accepted").length ===
        (turn.acceptedMovePly === null ? 0 : 1),
  );

export const gameInvocationsSchema = z.strictObject({
  gameId: gameIdSchema,
  version: gameVersionSchema,
  turns: z.array(aiTurnRecordSchema),
});

export const timedInvocationsMediaType = "application/vnd.neurochess.invocations.v2+json";
export const invocationRevisionHeader = "x-neurochess-invocation-revision";
export const invocationRevisionSchema = z.string().regex(/^[a-f0-9]{64}$/);
const milliseconds = z.int().nonnegative();
const invocationTimingSchema = z
  .strictObject({
    catalogMs: milliseconds.nullable(),
    inferenceMs: milliseconds.nullable(),
    turnElapsedMs: milliseconds,
  })
  .refine(
    ({ catalogMs, inferenceMs, turnElapsedMs }) =>
      (catalogMs === null || catalogMs <= turnElapsedMs) &&
      (inferenceMs === null || inferenceMs <= turnElapsedMs),
  );

// v1 omits timing. A negotiated response uses null for historical or unresolved attempts.
const reportedAttemptSchema = modelInvocationSchema
  .safeExtend({ timing: invocationTimingSchema.nullish() })
  .refine(({ timing, durationMs }) => !timing || durationMs !== null);
const reportedTurnSchema = aiTurnRecordSchema.safeExtend({
  attempts: z.array(reportedAttemptSchema),
});
export const invocationReportSchema = gameInvocationsSchema.extend({
  turns: z.array(reportedTurnSchema),
});
export const invocationResponseSchema = z.union([
  z.strictObject({ gameId: gameIdSchema, version: gameVersionSchema, unchanged: z.literal(true) }),
  invocationReportSchema,
]);

export type InvocationTiming = z.infer<typeof invocationTimingSchema>;
export type ModelInvocation = z.infer<typeof reportedAttemptSchema>;
export type AiTurnRecord = z.infer<typeof reportedTurnSchema>;
export type GameInvocations = z.infer<typeof invocationReportSchema>;
export type InvocationReport = GameInvocations & { readonly pauseReason?: PauseReason };
