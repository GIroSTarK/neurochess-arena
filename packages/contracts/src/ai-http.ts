import { z } from "zod";

import { aiControlledTurnCommandSchema } from "./ai-game.js";
import { gameErrorResponseSchema } from "./game.js";
import { aiProviderSchema } from "./provider.js";

export const sessionApiKeySchema = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[\x21-\x7e]+(?![\s\S])/);
const sessionCredentialSchema = z.strictObject({ apiKey: sessionApiKeySchema });
const referenceId = z.uuid().transform((value) => value.toLowerCase());
export const savedCredentialReferenceSchema = z.strictObject({
  credentialId: referenceId,
  credentialGeneration: referenceId,
});
export const providerCredentialSourceSchema = z.union([
  sessionCredentialSchema,
  savedCredentialReferenceSchema,
]);
export const modelDiscoveryRequestSchema = z.union([
  sessionCredentialSchema.extend({ provider: aiProviderSchema }),
  savedCredentialReferenceSchema.extend({ provider: aiProviderSchema }),
]);
export const aiTurnRequestSchema = z.union([
  aiControlledTurnCommandSchema.extend(sessionCredentialSchema.shape),
  aiControlledTurnCommandSchema.extend(savedCredentialReferenceSchema.shape),
]);
export const aiRequestErrorCodeSchema = z.enum([
  "AI_TURN_IN_PROGRESS",
  "AI_TURN_RECOVERY_REQUIRED",
  "AI_TURN_CANCELLED",
  "AI_ADAPTER_UNAVAILABLE",
  "AI_PARAMETERS_INVALID",
  "AI_CONTROLLER_LOST",
  "AI_CONTROLLER_BUSY",
]);
export const aiErrorResponseSchema = z.union([
  gameErrorResponseSchema,
  z.strictObject({ code: aiRequestErrorCodeSchema, requestId: z.string().min(1) }),
]);

export type ModelDiscoveryRequest = z.infer<typeof modelDiscoveryRequestSchema>;
export type SavedCredentialReference = z.infer<typeof savedCredentialReferenceSchema>;
export type ProviderCredentialSource = z.infer<typeof providerCredentialSourceSchema>;
export type AiTurnRequest = z.infer<typeof aiTurnRequestSchema>;
export type AiRequestErrorCode = z.infer<typeof aiRequestErrorCodeSchema>;
