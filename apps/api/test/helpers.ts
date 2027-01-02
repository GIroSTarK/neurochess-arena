import { createHash, randomUUID } from "node:crypto";

import {
  type AiGameConfiguration,
  createdAiGameSchema,
  type GameSnapshot,
  gameSnapshotSchema,
  type MoveCommand,
} from "@neurochess/contracts";
import {
  createCredentialRepository,
  createGameRepository,
  createProfileRepository,
  type DatabaseConnection,
  type GameRepository,
  games,
  guestSessions,
} from "@neurochess/database";
import { eq, inArray } from "drizzle-orm";
import { expect } from "vitest";

import { integrationDatabase } from "../../../test/database.js";
import { createAnalysisService } from "../src/analysis/service.js";
import { buildApp, type BuildAppOptions } from "../src/app.js";
import type { AccountAuth } from "../src/auth/service.js";
import { createCredentialCipher, type CredentialCipher } from "../src/credentials/crypto.js";
import { createCredentialService } from "../src/credentials/service.js";
import { createGameService } from "../src/games/service.js";
import { createGuestService, GUEST_COOKIE_NAME } from "../src/guests/service.js";
import type { GuestPrincipal } from "../src/identity/principal.js";
import { monitorGameRepository } from "../src/monitoring/game-repository.js";
import { createOperations } from "../src/monitoring/operations.js";
import { createProfileService } from "../src/profiles/service.js";
import type { AiAdapters } from "../src/providers/adapter.js";
import { createProviderModelService } from "../src/providers/model-service.js";
import { createRoomEvents, type RoomEvents } from "../src/realtime/room-events.js";
import { createRoomService } from "../src/rooms/service.js";

import {
  access,
  createTestGameService,
  humanMatch,
  output,
  turnCommand,
  whiteAi,
} from "./ai-turn-helpers.js";
import { createScriptedAdapter } from "./providers/scripted-adapter.js";

export const WEB_ORIGIN = "http://localhost:5173";
export const KNIGHT_CYCLE = ["g1f3", "g8f6", "f3g1", "f6g8"];
export const FOOLS_MATE = ["f2f3", "e7e5", "g2g4", "d8h4"];

export interface TestApi {
  readonly app: Awaited<ReturnType<typeof buildApp>>;
  readonly database: DatabaseConnection;
  readonly repository: GameRepository;
  readonly roomEvents: RoomEvents;
}

export interface TestGuest {
  readonly principal: GuestPrincipal;
  readonly id: string;
  readonly cookie: string;
  readonly token: string;
}

export class ApiHarness {
  constructor(protected readonly openDatabase = integrationDatabase) {}
  private readonly instances = new Set<TestApi>();
  protected readonly guestIds = new Set<string>();

  async createApi(
    options: {
      ttlSeconds?: number;
      repository?: (repository: GameRepository) => GameRepository;
      logger?: BuildAppOptions["logger"];
      operations?: BuildAppOptions["operations"];
      aiAdapters?: AiAdapters;
      providerTimeouts?: { discoveryMs?: number; turnMs?: number };
      auth?: (database: DatabaseConnection, roomEvents: RoomEvents) => AccountAuth;
      roomRealtimeLimits?: BuildAppOptions["roomRealtimeLimits"];
      requestLimits?: BuildAppOptions["requestLimits"];
      trustedProxyIp?: string;
      credentials?: (database: DatabaseConnection) => NonNullable<BuildAppOptions["credentials"]>;
      credentialCipher?: CredentialCipher | null;
    } = {},
  ): Promise<TestApi> {
    const database = this.openDatabase();
    const operations = options.operations ?? createOperations();
    const original = monitorGameRepository(createGameRepository(database), operations);
    const repository = options.repository?.(original) ?? original;
    const roomEvents = createRoomEvents();
    const guests = createGuestService(repository, options.ttlSeconds ?? 86_400);
    const aiAdapters = options.aiAdapters ?? {};
    const credentialCipher =
      options.credentialCipher === undefined
        ? createCredentialCipher({
            keyId: "integration-fixture",
            key: Buffer.alloc(32, 7).toString("base64"),
          })
        : options.credentialCipher;
    const app = await buildApp({
      operations,
      logger: options.logger ?? false,
      readiness: database,
      analysis: createAnalysisService(repository),
      webOrigin: WEB_ORIGIN,
      ...(options.requestLimits ? { requestLimits: options.requestLimits } : {}),
      ...(options.trustedProxyIp ? { trustedProxyIp: options.trustedProxyIp } : {}),
      rooms: createRoomService(repository, roomEvents),
      roomEvents,
      ...(options.roomRealtimeLimits ? { roomRealtimeLimits: options.roomRealtimeLimits } : {}),
      ...(options.auth
        ? {
            auth: options.auth(database, roomEvents),
            profiles: createProfileService(createProfileRepository(database)),
            credentials:
              options.credentials?.(database) ??
              createCredentialService(
                createCredentialRepository(database),
                credentialCipher ?? undefined,
              ),
          }
        : {}),
      providerApi: {
        models: createProviderModelService(repository, {
          operations,
          aiAdapters,
          ...(credentialCipher ? { credentialCipher } : {}),
        }),
        guests,
        ...(options.providerTimeouts?.discoveryMs === undefined
          ? {}
          : { discoveryTimeoutMs: options.providerTimeouts.discoveryMs }),
      },
      gameApi: {
        games: createGameService(repository, {
          operations,
          roomEvents,
          aiAdapters,
          ...(credentialCipher ? { credentialCipher } : {}),
        }),
        guests,
        ...(options.providerTimeouts?.turnMs === undefined
          ? {}
          : { turnTimeoutMs: options.providerTimeouts.turnMs }),
      },
    });
    const instance = { app, database, repository, roomEvents };
    this.instances.add(instance);

    return instance;
  }

  async guest(api: TestApi, previousCookie?: string): Promise<TestGuest> {
    const response = await api.app.inject({
      method: "POST",
      url: "/guest-session",
      payload: {},
      headers: { origin: WEB_ORIGIN, ...(previousCookie ? { cookie: previousCookie } : {}) },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ status: "ready" });
    const token = response.cookies.find((cookie) => cookie.name === GUEST_COOKIE_NAME)?.value;
    expect(token).toBeDefined();
    if (!token) throw new Error("Guest cookie missing");
    const [record] = await api.database.db
      .select()
      .from(guestSessions)
      .where(eq(guestSessions.tokenHash, tokenHash(token)));
    if (!record) throw new Error("Guest record missing");
    this.guestIds.add(record.id);

    return {
      id: record.id,
      principal: { kind: "guest", guestSessionId: record.id },
      cookie: `${GUEST_COOKIE_NAME}=${token}`,
      token,
    };
  }

  async close(api: TestApi): Promise<void> {
    await api.app.close();
    await api.database.close();
    this.instances.delete(api);
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.instances].map((api) => this.close(api)));
    // Keep cleanup independent of API pools that a test may have closed or faulted.
    const database = this.openDatabase();

    try {
      await this.deleteFixtures(database.db);
    } finally {
      await database.close();
    }
  }

  protected async deleteFixtures(db: DatabaseConnection["db"]): Promise<void> {
    // Delete only this harness's fixtures, never truncate a configured database.
    if (this.guestIds.size === 0) return;

    try {
      await db.transaction(async (tx) => {
        await tx.delete(games).where(inArray(games.ownerGuestSessionId, [...this.guestIds]));
        await tx.delete(guestSessions).where(inArray(guestSessions.id, [...this.guestIds]));
      });
    } finally {
      this.guestIds.clear();
    }
  }
}

export function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function command(snapshot: GameSnapshot, move: string): MoveCommand {
  return {
    gameId: snapshot.gameId,
    expectedVersion: snapshot.version,
    commandId: randomUUID(),
    move,
  };
}

export function submit(api: TestApi, guest: TestGuest, move: MoveCommand) {
  return api.app.inject({
    method: "POST",
    url: `/games/${move.gameId}/moves`,
    payload: move,
    headers: { origin: WEB_ORIGIN, cookie: guest.cookie },
  });
}

export const humanWhite = {
  mode: "ai_vs_human",
  seats: { white: { type: "human" }, black: whiteAi },
} satisfies AiGameConfiguration;

export async function createGuestGame(
  api: TestApi,
  guest: TestGuest,
  human: "white" | "black" = "white",
): Promise<GameSnapshot> {
  const response = await api.app.inject({
    method: "POST",
    url: "/games",
    payload: human === "white" ? humanWhite : humanMatch,
    headers: { origin: WEB_ORIGIN, cookie: guest.cookie },
  });
  expect(response.statusCode, response.body).toBe(201);

  return createdAiGameSchema.parse(response.json()).snapshot;
}

export async function claimController(
  api: TestApi,
  guest: TestGuest,
  snapshot: GameSnapshot,
  controllerId: string,
) {
  const response = await api.app.inject({
    method: "POST",
    url: `/games/${snapshot.gameId}/controller`,
    payload: {
      gameId: snapshot.gameId,
      controllerId,
      expectedVersion: snapshot.version,
      action: "acquire",
    },
    headers: { origin: WEB_ORIGIN, cookie: guest.cookie },
  });
  expect(response.statusCode, response.body).toBe(200);
}

export async function snapshot(
  api: TestApi,
  guest: TestGuest,
  gameId: string,
): Promise<GameSnapshot> {
  const response = await api.app.inject({
    method: "GET",
    url: `/games/${gameId}`,
    headers: { cookie: guest.cookie },
  });
  expect(response.statusCode, response.body).toBe(200);

  return gameSnapshotSchema.parse(response.json());
}

export async function play(
  api: TestApi,
  guest: TestGuest,
  initial: GameSnapshot,
  moves: readonly string[],
  human: "white" | "black" = "white",
): Promise<GameSnapshot> {
  const firstAiIndex = initial.turn === human ? 1 : 0;
  const aiMoves = moves.filter((_, index) => index % 2 === firstAiIndex);
  const adapter = createScriptedAdapter({
    provider: "openai",
    moves: aiMoves.map((move) => output(move)),
  });
  const service = createTestGameService(api, { openai: adapter });

  if (initial.version === 0 && aiMoves.length > 0) {
    await claimController(api, guest, initial, initial.gameId);
  }

  let current = initial;

  for (const uci of moves) {
    if (current.turn !== human) {
      current = await service.aiTurn(
        guest.principal,
        turnCommand(current, current.gameId),
        access(),
      );
      expect(current.moves.at(-1)?.uci).toBe(uci);
      continue;
    }

    const response = await submit(api, guest, command(current, uci));
    expect(response.statusCode, response.body).toBe(200);
    current = gameSnapshotSchema.parse(response.json());
  }

  return current;
}
