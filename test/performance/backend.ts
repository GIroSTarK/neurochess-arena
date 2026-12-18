import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { cpus, release } from "node:os";

import { restoreGame } from "@neurochess/chess";
import {
  aiErrorResponseSchema,
  gameInvocationsSchema,
  type GameSnapshot,
  gameSnapshotSchema,
  heartbeatVersionHeader,
  invocationReportSchema,
  invocationRevisionHeader,
  roomServerMessageSchema,
  timedInvocationsMediaType,
} from "@neurochess/contracts";
import { gameAnalysisSamples, lockSharedRooms, roomHistoryAccess } from "@neurochess/database";
import { eq, sql } from "drizzle-orm";
import type { LightMyRequestResponse } from "fastify";

import type { AccountPrincipal } from "../../apps/api/src/identity/principal.js";
import { createRoomPresence } from "../../apps/api/src/realtime/presence.js";
import { createRoomSynchronization } from "../../apps/api/src/realtime/synchronization.js";
import { createRoomService } from "../../apps/api/src/rooms/service.js";
import {
  createTestGameService,
  output,
  turnCommand,
  whiteAi,
} from "../../apps/api/test/ai-turn-helpers.js";
import { analysisSample } from "../../apps/api/test/analysis-helpers.js";
import { claimController, command, type TestApi, WEB_ORIGIN } from "../../apps/api/test/helpers.js";
import { createScriptedAdapter } from "../../apps/api/test/providers/scripted-adapter.js";
import { turnCatalog } from "../../apps/api/test/providers/turn-catalog.js";
import { RoomApiHarness } from "../../apps/api/test/room-api-helpers.js";
import { RoomHistoryHarness } from "../../apps/api/test/room-history-helpers.js";
import { integrationDatabase, testDatabaseUrl } from "../database.js";
import setup from "../integration-setup.js";

import {
  measure,
  measuredDatabase,
  measuredRepository,
  repetitions,
  summary,
} from "./backend-metrics.js";

// Fixed standard-start UCI line keeps both games identical even if move ordering changes.
const moves = [
  "b2b3 c7c6 d2d4 f7f6 a2a4 d7d6 f2f4 d8c7 a1a2 e7e5 b3b4 c8e6 d4e5 f8e7 b4b5 h7h6 g1h3 c7d8 e2e3 e6d5",
  "b5c6 b7b6 a2b2 d5c4 b2a2 e7f8 e1d2 c4e2 c1b2 f6e5 h3f2 d6d5 c2c3 h8h7 d1e1 e2f3 e3e4 h7h8 g2g3 f8a3",
  "h2h3 h8h7 b2a3 d8d7 f1d3 d5d4 d3b5 d7b7 e1c1 g8e7 b5e2 a7a5 h1g1 b7c8 g1d1 a8a6 c6c7 a6a8 c7b8b c8b7",
  "f2d3 e5f4 a3c5 e8d7 d3e5 d7e8 a2a1 a8a7 h3h4 f3h1 d1g1 b7e4 e5c4 h6h5 e2d3 e4f5 c4b6 e7c6 g1f1 f5g5",
  "d3b5 g5f5 c3c4 a7a8 c1b2 f5f6 f1h1 f6d6 g3f4 d6d5 h1f1 h7h6 b8a7 d5e6 b5a6 a8a7 c5f8 e6g8 b6d5 e8f7",
  "f1h1 c6b8 a1a2 d4d3 d5e3 a7b7 b2c1 b7b6 c1b2 h6c6 d2d1 c6h6 d1c1 h6h8 b2g2 b6d6 h1h3 f7f6 g2d2 d6e6",
  "e3d1 b8d7 h3g3 g8f7 a2a1 e6a6 d2h2 a6a7 g3f3 f6g6 f3g3 g6f6 a1a2 f7f8 h2h1 f8e8 g3e3 f6g6 c4c5 e8f7",
  "h1h2 d7f8 h2c2 f7f5 d1b2 a7d7 a2a1 f5f6 e3e7 d7b7 a1a3 h8h6 b2d1 d3c2 b1c3 f6a6 e7e4 b7a7 c3a2 a6c4",
  "e4e1 c4f1 d1b2 f1f3 b2d3 a7a6 e1e5 a6b6 e5f5 f3f4 d3f4 g6f5 f4d5 b6b8 d5b6 f5f4 a3f3 f4f3 c1c2 h6d6",
  "c5d6 f8e6 b6c8 f3g2 a2c1 g2f1 c1a2 b8b1 a2c3 e6g5 c3b1 g5f3 c8b6 f3d4 c2d2 d4e6 d2c2 e6c5 c2b2 c5d3",
  "b2a3 d3b4 a3b2 b4a6 b6d7 f1e1 b2c3 e1e2 c3b3 e2e1 d7f8 a6b4 b3a3 e1f2 d6d7 f2e2 f8e6 g7g5 d7d8r e2f1",
]
  .join(" ")
  .split(" ");

function bytes(response: LightMyRequestResponse) {
  if (response.statusCode !== 200) {
    const failure = aiErrorResponseSchema.safeParse(response.json());
    console.error("Unexpected HTTP response", response.statusCode, failure.data?.code);
    throw new Error("Unexpected HTTP response");
  }
  return response.rawPayload.byteLength;
}

async function reconciliation(api: TestApi, principal: AccountPrincipal, snapshot: GameSnapshot) {
  let delivered = Promise.withResolvers<number>();
  const sync = createRoomSynchronization({
    principal,
    gameId: snapshot.gameId,
    rooms: createRoomService(api.repository),
    presence: createRoomPresence(() => undefined),
    deliveryMs: 5000,
    synchronized: () => undefined,
    send(frame) {
      const data = JSON.stringify(roomServerMessageSchema.parse(frame));
      if (frame.type === "revision") {
        assert.equal(frame.version, snapshot.version);
        delivered.resolve(Buffer.byteLength(data));
      }
      return true;
    },
    close: () => delivered.reject(new Error("Room synchronization failed")),
  });
  const refresh = () => {
    delivered = Promise.withResolvers<number>();
    sync.refresh(true);
    return delivered.promise;
  };
  try {
    await refresh();
    return await measure("WS reconcile", refresh);
  } finally {
    sync.stop();
  }
}

async function contendedAnalysis(gameId: string, upload: () => Promise<LightMyRequestResponse>) {
  // Keep blocker, wait probes and per-trial fixture cleanup out of API SQL counts.
  const observer = integrationDatabase();
  const waits: number[] = [];
  try {
    const result = await measure(
      "room analysis",
      async () => {
        let pending: Promise<LightMyRequestResponse> | undefined;
        try {
          await observer.db.transaction(async (tx) => {
            await lockSharedRooms(tx);
            pending = upload();
            // Confirm a real waiter before release. A fixed sleep before dispatch
            // can elapse during authentication and leave the lock uncontended.
            const deadline = performance.now() + 5000;
            do {
              const { rows } = await tx.execute<{ ms: number }>(sql`
                select (extract(epoch from clock_timestamp() - waitstart) * 1000)::float8 as ms
                from pg_locks where locktype = 'advisory' and not granted
                  and pg_backend_pid() = any(pg_blocking_pids(pid))`);
              const wait = rows[0]?.ms;
              if (wait !== undefined && wait >= 5) {
                waits.push(wait);
                return;
              }
            } while (performance.now() < deadline);
            throw new Error("Missing advisory lock wait");
          });
        } catch (error) {
          await pending;
          throw error;
        }
        assert(pending);
        return bytes(await pending);
      },
      async () => {
        await observer.db.delete(gameAnalysisSamples).where(eq(gameAnalysisSamples.gameId, gameId));
      },
    );
    return { ...result, waitMs: summary(waits) };
  } finally {
    await observer.close();
  }
}

async function run(harness: RoomApiHarness) {
  const adapter = createScriptedAdapter({
    provider: "openai",
    models: moves.map(() => async ({ beforeDispatch }) => {
      assert.equal(await beforeDispatch?.(), null);
      return { ok: true, models: turnCatalog("openai") };
    }),
    moves: moves.map((move) => async ({ beforeDispatch, context }) => {
      assert.equal(await beforeDispatch?.(), null);
      assert(context.legalMoves.includes(move));
      return output(move);
    }),
  });
  const { api, owner, invitation } = await harness.room("white", {
    aiAdapters: { openai: adapter },
    repository: measuredRepository,
  });
  const opponent = await harness.guest(api);
  const joined = await harness.join(api, opponent.cookie, invitation, randomUUID());
  let room = joined.snapshot;
  const games = createTestGameService(api);
  const guest = await harness.guest(api);
  const created = await harness.createGame(api, guest.cookie, {
    mode: "ai_vs_ai",
    seats: { white: whiteAi, black: whiteAi },
  });
  let ai = created.snapshot;
  const { gameId } = ai;
  const base = "/games/" + gameId;
  const controllerId = randomUUID();
  const rejectedControllerId = randomUUID();
  await claimController(api, guest, ai, controllerId);
  let lastHeartbeat = performance.now();
  const heartbeat = async (compact = false) => {
    const response = await api.app.inject({
      method: "POST",
      url: base + "/controller",
      payload: { gameId, action: "heartbeat", controllerId },
      headers: {
        cookie: guest.cookie,
        origin: WEB_ORIGIN,
        ...(compact ? { [heartbeatVersionHeader]: String(ai.version) } : {}),
      },
    });
    const size = bytes(response);
    if (compact) {
      assert.deepEqual(response.json(), { gameId, version: ai.version, state: ai.state });
    }
    lastHeartbeat = performance.now();
    return size;
  };
  const maintainControl = async () => {
    if (performance.now() - lastHeartbeat >= 3000) await heartbeat();
  };
  const turn = async () => {
    const response = await harness.post(api, guest.cookie, base + "/ai-turn", {
      ...turnCommand(ai, controllerId),
      apiKey: "benchmark-sentinel",
    });
    const size = bytes(response);
    ai = gameSnapshotSchema.parse(response.json());
    assert.equal(ai.state, "active");
    assert.equal(ai.moves.length, adapter.moveCalls);
    return size;
  };
  const telemetry = (headers: Record<string, string> = {}) =>
    api.app.inject({ url: base + "/invocations", headers: { cookie: guest.cookie, ...headers } });
  const { rows } = await api.database.db.execute(sql`show server_version`);
  console.log(
    JSON.stringify({
      node: process.version,
      os: process.platform,
      release: release(),
      cpu: cpus()[0]?.model,
      postgres: rows[0]?.server_version,
    }),
  );
  for (const ply of [20, 100, 220]) {
    console.error("Preparing checkpoint at ply", ply);
    while (ai.moves.length < ply - repetitions) {
      await maintainControl();
      await turn();
    }
    await heartbeat();
    const turns = await measure("AI turn", turn, maintainControl);
    assert.equal(ai.moves.length, ply);
    assert.equal(adapter.discoveryCalls, ply);
    const history = moves.slice(0, ply);
    const restore = () => {
      const restored = restoreGame({
        moves: history,
        lifecycle: { state: "active", result: "*", terminationReason: null },
      });
      assert(restored.ok);
      return restored.value;
    };
    assert.equal(restore().snapshot().fen, ai.fen);
    const aggregate = await measure(
      "restore",
      async () => {
        restore();
        return 0;
      },
      maintainControl,
    );
    const control = await measure("heartbeat", heartbeat);
    const compact = await measure("compact heartbeat", () => heartbeat(true));
    const rejected = await measure(
      "rejected heartbeat",
      async () => {
        const response = await harness.post(api, guest.cookie, base + "/controller", {
          gameId,
          action: "heartbeat",
          controllerId: rejectedControllerId,
        });
        assert.equal(response.statusCode, 409);
        assert.equal(aiErrorResponseSchema.parse(response.json()).code, "AI_CONTROLLER_LOST");
        return response.rawPayload.byteLength;
      },
      maintainControl,
    );
    assert.equal(gameInvocationsSchema.parse((await telemetry()).json()).turns.length, ply);
    const reads = await measure(
      "invocations",
      async () => bytes(await telemetry()),
      maintainControl,
    );
    const full = await telemetry({ accept: timedInvocationsMediaType });
    assert.equal(invocationReportSchema.parse(full.json()).turns.length, ply);
    const revision = full.headers[invocationRevisionHeader];
    assert(typeof revision === "string");
    const miss = revision === "0".repeat(64) ? "1".repeat(64) : "0".repeat(64);
    const measureReport = (name: string, headers: Record<string, string>) =>
      measure(
        name,
        async () => {
          const response = await telemetry({ accept: timedInvocationsMediaType, ...headers });
          assert.equal(response.headers[invocationRevisionHeader], revision);
          assert(response.rawPayload.equals(full.rawPayload));
          return bytes(response);
        },
        maintainControl,
      );
    const initial = await measureReport("full v2 invocations", {});
    const missed = await measureReport("v2 invocation miss", { [invocationRevisionHeader]: miss });
    const polls = await measure(
      "unchanged invocations",
      async () => {
        const response = await telemetry({
          accept: timedInvocationsMediaType,
          [invocationRevisionHeader]: revision,
        });
        assert.deepEqual(response.json(), { gameId, version: ai.version, unchanged: true });
        return bytes(response);
      },
      maintainControl,
    );

    const roomMove = async () => {
      const player = room.turn === "white" ? owner : opponent;
      room = await games.move(player.principal, command(room, moves[room.moves.length]!));
      return 0;
    };
    while (room.moves.length < ply - repetitions) {
      await maintainControl();
      await roomMove();
    }
    const roomMoves = await measure("room move", roomMove, maintainControl);
    assert.equal(room.fen, ai.fen);
    await heartbeat();
    const ws = await reconciliation(api, owner.principal, room);
    const samples = Array.from({ length: Math.min(ply + 1, 32) }, (_, i) =>
      analysisSample(room, ply - i),
    );
    const upload = () =>
      harness.post(api, owner.cookie, "/games/" + room.gameId + "/analysis", { samples });
    bytes(await upload());
    await heartbeat();
    const analysis = await contendedAnalysis(room.gameId, upload);
    console.log(
      JSON.stringify({
        ply,
        metrics: [
          turns,
          aggregate,
          control,
          compact,
          rejected,
          reads,
          initial,
          missed,
          polls,
          roomMoves,
          ws,
          analysis,
        ],
      }),
    );
  }
}

async function historyClear() {
  const harness = new RoomHistoryHarness(measuredDatabase);
  try {
    const api = await harness.createAuthenticatedApi({ repository: measuredRepository });
    const { db } = api.database;
    const { principal } = await harness.account(api);
    const opponent = await harness.account(api);
    const games = createTestGameService(api);
    const access: (typeof roomHistoryAccess.$inferInsert)[] = [];
    const samples: (typeof gameAnalysisSamples.$inferInsert)[] = [];
    for (let i = 0; i < 200; i++) {
      const { snapshot } = await harness.seedRoom(api, principal.userId, "white", {
        state: "aborted",
        opponent: opponent.principal,
      });
      const { score, ...sample } = analysisSample(snapshot);
      const row = { userId: principal.userId, gameId: snapshot.gameId };
      access.push(row);
      samples.push({ ...row, ...sample, centipawns: score.value });
    }
    const peerId = opponent.principal.userId;
    await db.insert(gameAnalysisSamples).values(samples.map((s) => ({ ...s, userId: peerId })));
    const metrics = await measure(
      "clear history",
      async () => {
        const result = await games.clearHistory(principal, { confirm: true });
        assert.equal(result.status, "deleted");
        return Buffer.byteLength(JSON.stringify(result));
      },
      async () => {
        await db.insert(roomHistoryAccess).values(access).onConflictDoNothing();
        await db.insert(gameAnalysisSamples).values(samples);
      },
    );
    for (const table of [gameAnalysisSamples, roomHistoryAccess]) {
      assert.equal(await db.$count(table, eq(table.userId, principal.userId)), 0);
      assert.equal(await db.$count(table, eq(table.userId, peerId)), access.length);
    }
    console.log(JSON.stringify({ rooms: access.length, metrics: [metrics] }));
  } finally {
    await harness.dispose();
  }
}

async function main() {
  const url = new URL(testDatabaseUrl());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.search) {
    throw new Error("A local test database without URL options is required");
  }
  await setup();
  const harness = new RoomApiHarness(measuredDatabase);
  try {
    await run(harness);
  } finally {
    await harness.dispose();
  }
  await historyClear();
}

main().catch(() => {
  console.error(
    "Backend benchmark failed. Check the local test database and last completed series.",
  );
  process.exitCode = 1;
});
