import { z } from "zod";

import { aiGameConfigurationSchema, type AiGameMode } from "./ai-game.js";
import { gameSnapshotSchema, initialSnapshotSchema, unfinishedSnapshotSchema } from "./game.js";
import { humanGameConfigurationSchema } from "./room.js";

export const gameConfigurationSchema = z.discriminatedUnion("mode", [
  ...aiGameConfigurationSchema.options,
  humanGameConfigurationSchema,
]);

export const gameDetailsSchema = z.strictObject({
  snapshot: gameSnapshotSchema,
  configuration: gameConfigurationSchema,
});

export const createdAiGameSchema = z.strictObject({
  snapshot: initialSnapshotSchema,
  configuration: aiGameConfigurationSchema,
});

export const gameCapabilitiesSchema = z.strictObject({
  canMove: z.boolean(),
  canPause: z.boolean(),
  canResume: z.boolean(),
  canStep: z.boolean(),
  canRequestAiTurn: z.boolean(),
  canAbort: z.boolean(),
  canResign: z.boolean(),
  aiTurnInProgress: z.boolean(),
  requiresRecovery: z.boolean(),
});

export const gameViewSchema = gameDetailsSchema.extend({
  // The details endpoint also serves Sandbox, which has no public configuration.
  configuration: gameConfigurationSchema.nullable(),
  capabilities: gameCapabilitiesSchema,
});

export const unfinishedGameDetailsSchema = z.strictObject({
  game: gameDetailsSchema.extend({ snapshot: unfinishedSnapshotSchema }).nullable(),
});

export function isAiGameMode(mode: unknown): mode is AiGameMode {
  return mode === "ai_vs_ai" || mode === "ai_vs_human";
}

export type GameConfiguration = z.infer<typeof gameConfigurationSchema>;
export type GameDetails = z.infer<typeof gameDetailsSchema>;
export type CreatedAiGame = z.infer<typeof createdAiGameSchema>;
export type GameCapabilities = z.infer<typeof gameCapabilitiesSchema>;
export type GameView = z.infer<typeof gameViewSchema>;
export type UnfinishedGameDetails = z.infer<typeof unfinishedGameDetailsSchema>;
