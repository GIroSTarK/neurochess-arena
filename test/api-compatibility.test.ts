import {
  gameDetailsSchema,
  gameInvocationsSchema,
  gameReplayResponseSchema,
  gameSnapshotSchema,
  httpRouteErrors,
  matchesHttpError,
  roomServerMessageSchema,
} from "@neurochess/contracts";
import { expect, it } from "vitest";
import { z } from "zod";

import { routeInventory } from "../scripts/docs-reference.js";

import { previousReader, supportedSchemas } from "./api-compatibility.js";
import { guestFrame, initialGame, pausedGame, quotaTelemetry } from "./api-responses.js";
import baseline from "./api-v1.json" with { type: "json" };

it("assigns an error contract to every registered endpoint", () => {
  const { routes, operational } = routeInventory(process.cwd());
  expect(new Set(Object.keys(httpRouteErrors))).toEqual(new Set([...routes, ...operational]));
  for (const route of Object.keys(httpRouteErrors)) {
    const [method, path] = route.split(" ");
    expect(matchesHttpError(method!, path!, 400, "INVALID_REQUEST"), route).toBe(true);
    expect(matchesHttpError(method!, path!, 401, "INVALID_REQUEST"), route).toBe(false);
  }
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
] as const)("rejects %s with both v1 and current readers", (_, schema, input) => {
  expect(previousReader(schema).safeParse(input).success).toBe(false);
  expect(schema.safeParse(input).success).toBe(false);
});

it("preserves the HTTP and WebSocket formats consumed by open v1 tabs", () => {
  expect(z.toJSONSchema(z.object(supportedSchemas), { io: "input", reused: "ref" })).toEqual(
    baseline,
  );
});

it("rejects missing fields and additions to strict v1 objects even inside another response", () => {
  const details = previousReader(gameDetailsSchema);
  const snapshot = { ...pausedGame, pauseReason: "manual" };
  expect(details.safeParse({ snapshot: pausedGame, configuration: null }).success).toBe(true);
  expect(details.safeParse({ snapshot: pausedGame }).success).toBe(false);
  expect(details.safeParse({ snapshot, configuration: null }).success).toBe(false);
  expect(
    previousReader(roomServerMessageSchema).safeParse({
      ...guestFrame,
      room: { ...guestFrame.room, snapshot },
    }).success,
  ).toBe(false);
  expect(
    previousReader(gameInvocationsSchema).safeParse({
      ...quotaTelemetry,
      pauseReason: "manual",
    }).success,
  ).toBe(false);
});
