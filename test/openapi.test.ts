import {
  gameViewMediaType,
  heartbeatVersionHeader,
  invocationRevisionHeader,
  pauseReasonHeader,
  timedInvocationsMediaType,
} from "@neurochess/contracts";
import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, it } from "vitest";

import { openApiDocument } from "../apps/api/openapi/document.js";
import { routeInventory } from "../scripts/docs-reference.js";

import { failures, initialGame, quotaTelemetry } from "./api-responses.js";

const { paths, components } = await openApiDocument();
const ajv = new Ajv2020({ strict: false, validateFormats: false });

function accepts(path: string, status: number, media = "application/json") {
  const [verb, url] = path.split(" ") as ["get" | "post", string];
  const schema = paths[url]![verb]!.responses[status]!.content![media]!.schema!;
  return ajv.compile({ components, ...schema });
}

it("describes exactly the production HTTP operations with stable, distinct IDs", () => {
  const expected = routeInventory(process.cwd()).routes;
  expected.delete("GET /rooms/realtime");
  expected.delete("GET /sandbox/games/unfinished");
  expected.delete("POST /sandbox/games");
  const actual = new Set<string>();
  const ids = new Set<string>();
  for (const [name, schema] of Object.entries(components.schemas)) {
    expect(ajv.validateSchema(schema), name).toBe(true);
  }
  for (const [path, methods] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      actual.add(`${method.toUpperCase()} ${path.replace("{gameId}", ":gameId")}`);
      expect(operation.operationId).toMatch(/^[a-z][a-zA-Z]+$/);
      ids.add(operation.operationId);
      expect(operation.responses[429]!.headers!["Retry-After"]).toMatchObject({
        schema: { type: "integer" },
      });
      if (method === "post") {
        expect(operation.parameters).toContainEqual(
          expect.objectContaining({ name: "Origin", required: true }),
        );
        expect(operation.requestBody?.required).toBe(true);
        expect(ajv.validateSchema(operation.requestBody!.content["application/json"].schema)).toBe(
          true,
        );
      }
    }
  }
  expect(actual).toEqual(expected);
  expect(ids.size).toBe(actual.size);
  expect(paths["/games/{gameId}/ai-turn"]!.post!.operationId).toBe("requestAiTurn");
});

it("distinguishes cookie authority from optional and required identity assertions", () => {
  expect(components.securitySchemes.account).toMatchObject({
    type: "apiKey",
    in: "cookie",
    name: "__Secure-neurochess.session_token",
  });
  expect(paths["/rooms"]!.post!.security).toEqual([{ account: [] }]);
  expect(paths["/rooms/join"]!.post!.security).toEqual([{ account: [] }, { guest: [] }]);
  expect(paths["/rooms/invitations/resolve"]!.post!.security).toEqual([]);
  for (const path of [
    "/credentials",
    "/credentials/revoke",
    "/credentials/clear",
    "/games/history/clear",
    "/games/{gameId}/delete",
    "/api/auth/delete-account",
  ]) {
    expect(
      paths[path]!.post!.parameters.find((p) => p.name === "X-Neurochess-Expected-Account"),
    ).toMatchObject({ required: true, schema: { format: "uuid" } });
  }
  expect(paths["/games"]!.post!.parameters).toContainEqual(
    expect.objectContaining({
      name: "X-Neurochess-Identity",
      required: false,
    }),
  );
  expect(paths["/games/history"]!.get!.parameters).toContainEqual(
    expect.objectContaining({
      name: "limit",
      required: false,
      schema: { type: "integer", default: 20, maximum: 50, minimum: 1 },
    }),
  );
});

it("expands auth callbacks and exposes only the projected session and sign-in payloads", () => {
  for (const provider of ["google", "github"]) {
    const callback = paths[`/api/auth/callback/${provider}`]!.get!;
    expect(callback.security).toEqual([{ oauthState: [] }]);
    expect(callback.parameters).toContainEqual(
      expect.objectContaining({ name: "state", required: true }),
    );
    expect(callback.responses[303]!.headers!.Location).toMatchObject({ required: true });
    expect(callback.responses[200]).toBeUndefined();
  }
  expect(paths["/api/auth/verify-email"]!.get!.responses[303]!.content).toBeUndefined();
  const session = accepts("get /api/auth/get-session", 200);
  const account = {
    user: { id: initialGame.gameId, email: "player@example.org", emailVerified: true },
    session: { expiresAt: "2026-11-01T00:00:00Z", generation: "0".repeat(64) },
  };
  expect(session(null)).toBe(true);
  expect(session(account)).toBe(true);
  expect(session({ ...account, session: { ...account.session, id: initialGame.gameId } })).toBe(
    false,
  );
  const signIn = accepts("post /api/auth/sign-in/email", 200);
  expect(signIn({ success: true })).toBe(true);
  expect(signIn({ token: "fixture", user: account.user })).toBe(false);
});

it("keeps the AI input credential union exclusive, with pre-transform UUID validation", () => {
  const turn = paths["/games/{gameId}/ai-turn"]!.post!;
  const validate = ajv.compile(turn.requestBody!.content["application/json"].schema);
  const id = initialGame.gameId;
  const base = { gameId: id, commandId: id, controllerId: id, expectedVersion: 0 };
  expect(validate({ ...base, credentialId: id })).toBe(true);
  expect(validate({ ...base, apiKey: "fixture" })).toBe(true);
  expect(validate({ ...base, apiKey: "fixture", credentialId: id })).toBe(false);
  expect(validate({ ...base, credentialId: "invalid" })).toBe(false);
  expect(validate(base)).toBe(false);
});

it("validates specialized errors by operation and status against independent wire examples", () => {
  const turn = "post /games/{gameId}/ai-turn";
  const conflict = accepts(turn, 409);
  expect(conflict(failures.conflict)).toBe(true);
  expect(conflict({ ...failures.conflict, currentSnapshot: undefined })).toBe(false);
  expect(conflict(failures.controller)).toBe(true);
  expect(conflict(failures.illegal)).toBe(false);
  expect(accepts(turn, 422)({ code: "AI_PARAMETERS_INVALID", requestId: "1" })).toBe(true);
  expect(accepts(turn, 422)(failures.illegal)).toBe(false);
  expect(accepts("post /games/{gameId}/moves", 422)(failures.illegal)).toBe(true);
  const obsolete = accepts("post /games/{gameId}/analysis", 409);
  expect(
    obsolete({ code: "profile_obsolete", currentProfileId: "stockfish", requestId: "1" }),
  ).toBe(true);
  expect(obsolete(failures.conflict)).toBe(false);
  const limited = accepts("post /api/auth/sign-in/email", 429);
  expect(limited(failures.limited)).toBe(true);
  expect(limited({ ...failures.limited, code: "AUTH_RATE_LIMITED" })).toBe(true);
  expect(accepts(turn, 429)({ ...failures.limited, code: "AUTH_RATE_LIMITED" })).toBe(false);
});

it("keeps negotiated responses and polling headers distinct from v1", () => {
  const invocations = "get /games/{gameId}/invocations";
  const unchanged = { gameId: initialGame.gameId, version: 1, unchanged: true };
  expect(accepts(invocations, 200)(quotaTelemetry)).toBe(true);
  expect(accepts(invocations, 200)(unchanged)).toBe(false);
  expect(accepts(invocations, 200, timedInvocationsMediaType)(unchanged)).toBe(true);
  const report = paths["/games/{gameId}/invocations"]!.get!;
  expect(Object.keys(report.responses[200]!.headers!)).toEqual([
    invocationRevisionHeader,
    pauseReasonHeader,
  ]);
  expect(report.parameters.some((p) => p.name === invocationRevisionHeader)).toBe(true);
  expect(
    paths["/games/{gameId}/details"]!.get!.responses[200]!.content![gameViewMediaType],
  ).toBeDefined();
  expect(
    paths["/games/{gameId}/controller"]!.post!.parameters.some(
      (p) => p.name === heartbeatVersionHeader,
    ),
  ).toBe(true);
});
