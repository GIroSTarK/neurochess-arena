import {
  gameInvocationsSchema,
  gameReplayResponseSchema,
  gameSnapshotSchema,
  gameViewSchema,
  httpRouteErrors,
  matchesHttpError,
  roomServerMessageSchema,
} from "@neurochess/contracts";
import { expect, it } from "vitest";

import { routeInventory } from "../scripts/docs-reference.js";

import {
  activeAiCapabilities,
  guestFrame,
  initialGame,
  pausedGame,
  quotaTelemetry,
} from "./api-responses.js";

it("assigns an error contract to every registered endpoint", () => {
  const { routes, operational } = routeInventory(process.cwd());
  expect(new Set(Object.keys(httpRouteErrors))).toEqual(new Set([...routes, ...operational]));

  for (const route of Object.keys(httpRouteErrors)) {
    const [method, path] = route.split(" ");
    expect(matchesHttpError(method!, path!, 400, "INVALID_REQUEST"), route).toBe(true);
    expect(matchesHttpError(method!, path!, 401, "INVALID_REQUEST"), route).toBe(false);
  }
});

it("distinguishes OAuth callback failures from HTTP errors and treats deletion as idempotent", () => {
  const social = "/api/auth/sign-in/social";
  expect(matchesHttpError("POST", social, 503, "AUTH_OAUTH_FAILED")).toBe(false);
  expect(matchesHttpError("POST", social, 503, "AUTH_UNAVAILABLE")).toBe(true);
  const game = `/games/${initialGame.gameId}`;
  expect(matchesHttpError("POST", game + "/delete", 404, "NOT_FOUND")).toBe(false);
  expect(matchesHttpError("POST", game + "/delete", 409, "INVALID_GAME_STATE")).toBe(true);
  expect(matchesHttpError("GET", game + "/details", 404, "NOT_FOUND")).toBe(true);
});

it.each([
  ["playable moves while paused", gameSnapshotSchema, { ...pausedGame, legalMoves: ["e2e4"] }],
  [
    "an active replay",
    gameReplayResponseSchema,
    { snapshot: initialGame, initialFen: initialGame.fen },
  ],
  [
    "a missing provider error",
    gameInvocationsSchema,
    {
      ...quotaTelemetry,
      turns: [
        {
          ...quotaTelemetry.turns[0],
          attempts: [{ ...quotaTelemetry.turns[0]!.attempts[0], error: null }],
        },
      ],
    },
  ],
  [
    "a paused room with playable moves",
    roomServerMessageSchema,
    {
      ...guestFrame,
      room: { ...guestFrame.room, snapshot: { ...pausedGame, legalMoves: ["e2e4"] } },
    },
  ],
] as const)("rejects %s", (_, schema, input) => {
  expect(schema.safeParse(input).success).toBe(false);
});

it("requires the configuration field and rejects extra fields in HTTP and room payloads", () => {
  const snapshot = { ...pausedGame, pauseReason: "manual" };
  const view = {
    snapshot: pausedGame,
    capabilities: {
      ...activeAiCapabilities,
      canPause: false,
      canResume: true,
      canRequestAiTurn: false,
    },
  };
  const ai = { type: "ai", provider: "openai", modelId: "fixture", parameters: {} };
  const configuration = { mode: "ai_vs_ai", seats: { white: ai, black: ai } };
  expect(gameViewSchema.safeParse({ ...view, configuration }).success).toBe(true);
  expect(gameViewSchema.safeParse({ ...view, configuration: null }).success).toBe(false);
  expect(gameViewSchema.safeParse(view).success).toBe(false);
  expect(gameViewSchema.safeParse({ ...view, snapshot, configuration }).success).toBe(false);
  expect(
    roomServerMessageSchema.safeParse({
      ...guestFrame,
      room: { ...guestFrame.room, snapshot },
    }).success,
  ).toBe(false);
  expect(
    gameInvocationsSchema.safeParse({
      ...quotaTelemetry,
      pauseReason: "unknown",
    }).success,
  ).toBe(false);
});
