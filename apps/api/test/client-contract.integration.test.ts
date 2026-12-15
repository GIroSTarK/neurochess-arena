import { randomUUID } from "node:crypto";

import {
  aiErrorResponseSchema,
  analysisObsoleteResponseSchema,
  analysisReadResponseSchema,
  analysisWriteResponseSchema,
  authErrorResponseSchema,
  authSessionResponseSchema,
  credentialErrorResponseSchema,
  credentialListResponseSchema,
  credentialMetadataSchema,
  gameDetailsSchema,
  gameErrorResponseSchema,
  gameHistoryResponseSchema,
  gameInvocationsSchema,
  gameSnapshotSchema,
  modelDiscoveryResultSchema,
  rateLimitResponseSchema,
  roomErrorResponseSchema,
  roomViewSchema,
} from "@neurochess/contracts";
import type { LightMyRequestResponse } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { z } from "zod";

import {
  failures,
  guestFrame,
  initialGame,
  pausedGame,
  quotaFailure,
  quotaTelemetry,
} from "../../../test/api-responses.js";

import { aiMatch, control, output, turnCommand } from "./ai-turn-helpers.js";
import { analysisSample } from "./analysis-helpers.js";
import { command, WEB_ORIGIN } from "./helpers.js";
import { createScriptedAdapter } from "./providers/scripted-adapter.js";
import { turnCatalog } from "./providers/turn-catalog.js";
import { RoomSocketHarness } from "./room-socket-helpers.js";

const anyString: unknown = expect.any(String);
const harness = new RoomSocketHarness();
afterEach(() => harness.dispose());

function body<T>(response: LightMyRequestResponse, status: number, schema: z.ZodType<T>) {
  expect(response.statusCode).toBe(status);
  expect(response.headers["cache-control"]).toBe("no-store");
  expect(response.headers["content-type"]).toMatch(/^application\/json/);
  const raw: unknown = response.json();
  const parsed = schema.parse(raw);
  // Defaults and projections can hide missing or extra fields on the wire.
  expect(raw).toStrictEqual(parsed);
  return parsed;
}

function failure(
  response: LightMyRequestResponse,
  status: number,
  example: object,
  schema: z.ZodType = gameErrorResponseSchema,
) {
  expect(body(response, status, schema)).toStrictEqual({
    ...example,
    requestId: anyString,
  });
}

describe("current browser HTTP and WebSocket contracts", () => {
  it("projects the signed-in identity and saved key metadata and fences a stale tab", async () => {
    const api = await harness.createAuthenticatedApi();
    const { cookie, email, principal } = await harness.account(api);
    const session = "/api/auth/get-session";
    expect(body(await harness.get(api, "", session), 200, authSessionResponseSchema)).toBeNull();
    expect(body(await harness.get(api, cookie, session), 200, authSessionResponseSchema)).toEqual({
      user: { id: principal.userId, email, emailVerified: true },
      session: { expiresAt: anyString },
    });
    const stale = await api.app.inject({
      method: "POST",
      url: "/api/auth/sign-out",
      payload: {},
      headers: { origin: WEB_ORIGIN, cookie, "x-neurochess-expected-account": randomUUID() },
    });
    expect(body(stale, 401, authErrorResponseSchema).code).toBe("AUTH_UNAUTHORIZED");

    const credentialId = randomUUID();
    const saved = body(
      await harness.post(api, cookie, "/credentials", {
        credentialId,
        label: "Fixture",
        provider: "openai",
        apiKey: "fixture-only-1234",
        save: true,
      }),
      201,
      credentialMetadataSchema,
    );
    expect(saved).toEqual({
      credentialId,
      label: "Fixture",
      provider: "openai",
      maskedSuffix: "1234",
      createdAt: anyString,
    });
    expect(
      body(await harness.get(api, cookie, "/credentials"), 200, credentialListResponseSchema),
    ).toEqual({ credentials: [saved] });
    const guest = await harness.guest(api);
    expect(
      body(await harness.get(api, guest.cookie, "/credentials"), 401, credentialErrorResponseSchema)
        .code,
    ).toBe("CREDENTIAL_UNAUTHORIZED");
  });

  it("distinguishes a provider quota failure from application throttling on the same route", async () => {
    const adapter = createScriptedAdapter({ provider: "openai", models: [quotaFailure] });
    const api = await harness.createApi({
      aiAdapters: { openai: adapter },
      requestLimits: { policies: { discovery: { ip: 10, principal: 1, inFlight: 2 } } },
    });
    const { cookie } = await harness.guest(api);
    const discover = () =>
      harness.post(api, cookie, "/providers/models", {
        provider: "openai",
        apiKey: "contract-only-sentinel",
      });
    expect(body(await discover(), 200, modelDiscoveryResultSchema)).toEqual(quotaFailure);
    const limited = await discover();
    failure(limited, 429, failures.limited, rateLimitResponseSchema);
    expect(limited.headers["retry-after"]).toMatch(/^[1-9]\d*$/);
    expect(adapter.discoveryCalls).toBe(1);
  });

  it("returns a pause and private attempt on quota exhaustion, then accepts an explicit step", async () => {
    const catalog = { ok: true, models: turnCatalog("openai") } as const;
    const adapter = createScriptedAdapter({
      provider: "openai",
      models: [catalog, catalog],
      moves: [
        { ...quotaFailure, durationMs: 7, usage: null, providerRequestId: null },
        output("e2e4"),
      ],
    });
    const api = await harness.createAuthenticatedApi({ aiAdapters: { openai: adapter } });
    const { cookie } = await harness.account(api);
    const outsider = await harness.guest(api);
    failure(await harness.post(api, "", "/games", aiMatch), 401, failures.unauthorized);
    const created = body(
      await harness.post(api, cookie, "/games", aiMatch),
      201,
      gameDetailsSchema,
    );
    const { gameId } = created.snapshot;
    const base = "/games/" + gameId;
    expect(created).toEqual({ configuration: aiMatch, snapshot: { ...initialGame, gameId } });
    expect(body(await harness.get(api, cookie, base + "/details"), 200, gameDetailsSchema)).toEqual(
      created,
    );
    failure(await harness.get(api, outsider.cookie, base), 404, failures.missing);
    failure(
      await harness.post(api, cookie, base + "/moves", command(created.snapshot, "e2e4")),
      403,
      failures.forbidden,
    );
    const controllerId = randomUUID();
    const post = (path: string, payload: object) => harness.post(api, cookie, base + path, payload);
    failure(
      await post("/controller", { gameId, controllerId, action: "heartbeat" }),
      409,
      failures.controller,
      aiErrorResponseSchema,
    );
    expect(
      body(
        await post("/controller", { gameId, controllerId, action: "acquire", expectedVersion: 0 }),
        200,
        gameSnapshotSchema,
      ),
    ).toEqual(created.snapshot);

    const turn = {
      ...turnCommand(created.snapshot, controllerId),
      apiKey: "contract-only-sentinel",
    };
    const paused = body(await post("/ai-turn", turn), 200, gameSnapshotSchema);
    expect(paused).toEqual({ ...pausedGame, gameId });
    const telemetry = body(
      await harness.get(api, cookie, base + "/invocations"),
      200,
      gameInvocationsSchema,
    );
    const example = quotaTelemetry.turns[0]!;
    expect(telemetry).toStrictEqual({
      gameId,
      version: quotaTelemetry.version,
      turns: [
        {
          ...example,
          id: anyString,
          attempts: [
            {
              ...example.attempts[0],
              id: anyString,
              commandId: turn.commandId,
              durationMs: expect.any(Number) as unknown,
            },
          ],
        },
      ],
    });
    const stale = control(created.snapshot, "abort", controllerId);
    failure(await post("/lifecycle", stale), 409, {
      ...failures.conflict,
      currentSnapshot: paused,
    });
    failure(
      await harness.post(api, outsider.cookie, base + "/lifecycle", stale),
      404,
      failures.missing,
    );
    const stepped = body(
      await post("/ai-turn", {
        ...turnCommand(paused, controllerId),
        apiKey: "contract-only-sentinel",
        step: true,
      }),
      200,
      gameSnapshotSchema,
    );
    expect(stepped).toMatchObject({ state: "paused", version: 2, moves: [{ uci: "e2e4" }] });
    expect(adapter.moveCalls).toBe(2);
  });

  it("keeps analysis and terminal history private and identifies an obsolete engine profile", async () => {
    const api = await harness.createAuthenticatedApi();
    const { cookie } = await harness.account(api);
    const outsider = await harness.guest(api);
    const { snapshot } = await harness.createGame(api, cookie);
    const { gameId } = snapshot;
    const base = "/games/" + gameId;
    const sample = analysisSample(snapshot);
    const url = base + "/analysis";
    failure(
      await harness.post(api, cookie, url, {
        samples: [{ ...sample, profileId: "obsolete-profile" }],
      }),
      409,
      { code: "profile_obsolete", currentProfileId: sample.profileId },
      analysisObsoleteResponseSchema,
    );
    const stored = body(
      await harness.post(api, cookie, url, { samples: [sample] }),
      200,
      analysisWriteResponseSchema,
    );
    expect(stored).toMatchObject({ gameId, samples: [sample] });
    expect(body(await harness.get(api, cookie, url), 200, analysisReadResponseSchema)).toEqual({
      ...stored,
      nextCursor: null,
    });
    failure(await harness.get(api, outsider.cookie, url), 401, failures.unauthorized);
    const ended = body(
      await harness.post(api, cookie, base + "/lifecycle", {
        action: "abort",
        expectedVersion: snapshot.version,
        gameId,
        commandId: randomUUID(),
      }),
      200,
      gameSnapshotSchema,
    );
    expect(ended).toMatchObject({ state: "aborted", version: 1 });
    const history = body(
      await harness.get(api, cookie, "/games/history"),
      200,
      gameHistoryResponseSchema,
    );
    expect(history).toEqual({
      games: [
        {
          gameId,
          configuration: aiMatch,
          players: { white: null, black: null },
          state: "aborted",
          result: "*",
          terminationReason: "aborted",
          finishedAt: anyString,
        },
      ],
      nextCursor: null,
    });
    failure(await harness.get(api, outsider.cookie, "/games/history"), 401, failures.unauthorized);
  });

  it("rejects illegal human moves without advancing the version", async () => {
    const api = await harness.createApi();
    const { cookie } = await harness.guest(api);
    const { snapshot } = await harness.createGame(api, cookie, {
      mode: "ai_vs_human",
      seats: { white: { type: "human" }, black: aiMatch.seats.black },
    });
    const url = "/games/" + snapshot.gameId + "/moves";
    failure(await harness.post(api, cookie, url, command(snapshot, "e2e5")), 422, failures.illegal);
    const moved = body(
      await harness.post(api, cookie, url, command(snapshot, "e2e4")),
      200,
      gameSnapshotSchema,
    );
    expect(moved).toMatchObject({ version: 1, turn: "black", moves: [{ uci: "e2e4" }] });
  });

  it("matches the guest's private room frame to HTTP and denies a third identity", async () => {
    const { api, room, invitation } = await harness.room();
    const { gameId } = room.snapshot;
    const guest = await harness.guest(api);
    const outsider = await harness.guest(api);
    failure(
      await harness.post(api, guest.cookie, "/rooms/creation-operation", {}),
      401,
      failures.unauthorized,
      roomErrorResponseSchema,
    );
    const joined = await harness.join(api, guest.cookie, invitation, randomUUID());
    const url = "/rooms/" + gameId;
    expect(body(await harness.get(api, guest.cookie, url), 200, roomViewSchema)).toEqual(joined);
    failure(
      await harness.get(api, outsider.cookie, url),
      404,
      failures.missing,
      roomErrorResponseSchema,
    );
    const socket = await harness.connect(api, guest.cookie);
    socket.subscribe(gameId, "guest");
    const frame = await socket.next("snapshot");
    expect(frame.room).toEqual(joined);
    expect(frame).toEqual({
      ...guestFrame,
      room: {
        ...guestFrame.room,
        snapshot: { ...guestFrame.room.snapshot, gameId },
        players: {
          white: { kind: "account", username: anyString },
          black: { kind: "guest" },
        },
      },
    });
    const denied = await harness.connect(api, outsider.cookie);
    denied.subscribe(gameId, "guest");
    expect(await denied.closed).toBe(1008);
    expect(denied.messages).toEqual([{ protocol: 1, type: "access_lost" }]);
  });
});
