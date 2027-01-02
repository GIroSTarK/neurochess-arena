import { randomUUID } from "node:crypto";

import { gameSnapshotSchema, type RoomServerMessage } from "@neurochess/contracts";
import { aiControllers, authSessions, guestSessions, profiles } from "@neurochess/database";
import { eq, sql } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";

import { createRoomPresence } from "../src/realtime/presence.js";
import { createRoomSynchronization } from "../src/realtime/synchronization.js";
import { createRoomService } from "../src/rooms/service.js";

import { control, createTestGameService } from "./ai-turn-helpers.js";
import { countReads, measuredDatabase } from "./benchmark/backend-metrics.js";
import { claimController, command, createGuestGame, submit, WEB_ORIGIN } from "./helpers.js";
import { RoomApiHarness } from "./room-api-helpers.js";

const harness = new RoomApiHarness(measuredDatabase);
afterEach(() => harness.dispose());

it("reads the pending AI turn for details but skips it for a plain snapshot", async () => {
  const api = await harness.createApi();
  const guest = await harness.guest(api);
  const { snapshot } = await harness.createGame(api, guest.cookie);
  const path = `/games/${snapshot.gameId}`;
  const positionReads = await countReads(async () => {
    const response = await harness.get(api, guest.cookie, path);
    expect(response.json()).toEqual(snapshot);
  });
  const detailsReads = await countReads(async () => {
    const response = await harness.get(api, guest.cookie, path + "/details");
    expect(response.json()).toMatchObject({ snapshot, capabilities: { canRequestAiTurn: true } });
  });
  expect(positionReads.games).toBe(1);
  expect(detailsReads.games).toBe(1);
  expect(positionReads.ai_turn_reservations).toBeUndefined();
  expect(detailsReads.ai_turn_reservations).toBe(1);
});

it("authorizes unchanged telemetry on every request without replaying moves or returning attempts", async () => {
  const api = await harness.createApi();
  const guest = await harness.guest(api);
  const other = await harness.guest(api);
  const {
    snapshot: { gameId },
  } = await harness.createGame(api, guest.cookie);
  const header = "x-neurochess-invocation-revision";
  const read = (revision?: string, cookie = guest.cookie) =>
    api.app.inject({
      url: `/games/${gameId}/invocations`,
      headers: {
        cookie,
        origin: WEB_ORIGIN,
        ...(revision ? { [header]: revision } : {}),
      },
    });
  const first = await read();
  const revision = first.headers[header];
  expect(first.headers["content-type"]).toContain("application/json");
  expect(revision).toMatch(/^[a-f0-9]{64}$/);
  expect(first.json()).toEqual({ gameId, version: 0, pauseReason: null, turns: [] });
  expect(first.headers["access-control-expose-headers"]?.toString().toLowerCase()).toContain(
    header,
  );
  if (typeof revision !== "string") throw new Error("Missing telemetry revision");
  const reads = await countReads(async () => {
    const next = await read(revision);
    expect(next.headers[header]).toBe(revision);
    expect(next.json()).toEqual({ gameId, version: 0, pauseReason: null, unchanged: true });
  });
  expect(reads.moves).toBeUndefined();
  // The revision query joins both tables. Loading the full report would read them again.
  expect(reads).toMatchObject({ ai_turns: 1, model_invocations: 1 });
  expect((await read(revision, other.cookie)).statusCode).toBe(404);
  expect((await read("malformed")).statusCode).toBe(400);
  expect((await read("0".repeat(64))).json()).toEqual(first.json());
  const paused = await harness.post(api, guest.cookie, `/games/${gameId}/lifecycle`, {
    action: "pause",
    expectedVersion: 0,
    commandId: randomUUID(),
    gameId,
  });
  expect(paused.statusCode).toBe(200);
  const changed = await read(revision);
  expect(changed.json()).toEqual({ gameId, version: 1, pauseReason: "recovery", turns: [] });
  expect(changed.headers[header]).not.toBe(revision);
  const pausedPoll = await read(String(changed.headers[header]));
  expect(pausedPoll.json()).toEqual({
    gameId,
    version: 1,
    pauseReason: "recovery",
    unchanged: true,
  });
  await api.database.db
    .update(guestSessions)
    .set({ lastSeenAt: new Date(0), expiresAt: new Date(1) })
    .where(eq(guestSessions.id, guest.id));
  const expired = await read(String(changed.headers[header]));
  expect(expired.statusCode).toBe(401);
  expect(expired.headers[header]).toBeUndefined();
});

it("skips replay for matching heartbeats and rejected leases and returns snapshots on changes", async () => {
  const api = await harness.createApi({
    repository: (repository) => ({ ...repository, expiredAiControllers: async () => [] }),
  });
  const guest = await harness.guest(api);
  const other = await harness.guest(api);
  const { snapshot } = await harness.createGame(api, guest.cookie);
  const { gameId } = snapshot;
  const controllerId = randomUUID();
  const invalidClaim = await api.app.inject({
    method: "POST",
    url: `/games/${gameId}/controller`,
    headers: { origin: WEB_ORIGIN, cookie: guest.cookie },
    payload: {
      action: "acquire",
      expectedVersion: 0,
      knownVersion: 0,
      gameId,
      controllerId: randomUUID(),
    },
  });
  expect(invalidClaim.statusCode).toBe(400);
  await claimController(api, guest, snapshot, controllerId);
  const heartbeat = (knownVersion?: unknown, cookie = guest.cookie, id = controllerId) =>
    api.app.inject({
      method: "POST",
      url: `/games/${gameId}/controller`,
      headers: { origin: WEB_ORIGIN, cookie },
      payload: { action: "heartbeat", gameId, controllerId: id, knownVersion },
    });
  const reads = await countReads(async () => {
    const response = await heartbeat(0);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ gameId, version: 0, state: "active" });
  });
  expect(reads.moves).toBeUndefined();

  for (const invalid of [undefined, null, "0", -1, 1.2, Number.MAX_SAFE_INTEGER + 1]) {
    expect((await heartbeat(invalid)).statusCode).toBe(400);
  }

  expect((await heartbeat(0, other.cookie)).statusCode).toBe(404);
  const paused = await harness.post(
    api,
    guest.cookie,
    `/games/${gameId}/lifecycle`,
    control(snapshot, "pause", controllerId),
  );
  expect(paused.statusCode).toBe(200);
  expect((await heartbeat(0)).json()).toEqual(paused.json());
  expect((await heartbeat(1)).json()).toEqual({ gameId, version: 1, state: "paused" });
  const otherId = randomUUID();
  const denied = await countReads(async () => {
    for (const version of [0, 1]) {
      const lost = await heartbeat(version, guest.cookie, otherId);
      expect(lost.statusCode).toBe(409);
      expect(lost.json()).toMatchObject({ code: "AI_CONTROLLER_LOST" });
    }

    const busy = await harness.post(api, guest.cookie, `/games/${gameId}/controller`, {
      action: "acquire",
      gameId,
      controllerId: otherId,
      expectedVersion: 1,
    });
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ code: "AI_CONTROLLER_BUSY" });
  });
  expect(denied.moves).toBeUndefined();
  await api.database.db
    .update(aiControllers)
    .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
    .where(eq(aiControllers.gameId, gameId));
  expect((await heartbeat(1)).json()).toMatchObject({ code: "AI_CONTROLLER_LOST" });
  await api.repository.write((tx) =>
    tx.reserveAiTurn({
      gameId,
      expectedVersion: 1,
      commandId: randomUUID(),
      reservationId: randomUUID(),
    }),
  );
  const blocked = await countReads(async () => {
    const recovery = await harness.post(api, guest.cookie, `/games/${gameId}/controller`, {
      action: "acquire",
      gameId,
      controllerId: otherId,
      expectedVersion: 1,
    });
    expect(recovery.statusCode).toBe(409);
    expect(recovery.json()).toMatchObject({ code: "AI_TURN_RECOVERY_REQUIRED" });
  });
  expect(blocked.moves).toBeUndefined();
});

it("returns the full conflict snapshot on a compact heartbeat for a terminal game", async () => {
  const api = await harness.createApi();
  const guest = await harness.guest(api);
  const { snapshot } = await harness.createGame(api, guest.cookie);
  const { gameId } = snapshot;
  const controllerId = randomUUID();
  await claimController(api, guest, snapshot, controllerId);
  const stop = control(snapshot, "abort");
  const invalid = await harness.post(api, guest.cookie, `/games/${gameId}/lifecycle`, {
    ...stop,
    controllerId,
  });
  expect(invalid.statusCode).toBe(400);
  const stopped = await harness.post(api, guest.cookie, `/games/${gameId}/lifecycle`, stop);
  expect(stopped.statusCode).toBe(200);
  const terminal = gameSnapshotSchema.parse(stopped.json());
  expect(terminal.state).toBe("aborted");
  const result = await api.app.inject({
    method: "POST",
    url: `/games/${gameId}/controller`,
    headers: {
      origin: WEB_ORIGIN,
      cookie: guest.cookie,
    },
    payload: { action: "heartbeat", gameId, controllerId, knownVersion: terminal.version },
  });
  expect(result.statusCode).toBe(409);
  expect(result.json()).toMatchObject({ code: "GAME_CONFLICT", currentSnapshot: terminal });
});

it("routes a guest command once and rechecks expiry at each lock and commit", async () => {
  const api = await harness.createApi();
  const guest = await harness.guest(api);
  const initial = await createGuestGame(api, guest);
  const reads = await countReads(async () => {
    const result = await submit(api, guest, command(initial, "e2e4"));
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ version: 1, turn: "black" });
  });
  // Guest renewal lock, identity lock, post-identity, post-game and final checks.
  expect(reads).toMatchObject({ guest_sessions: 5, games: 2 });
});

it("rejects a room move if the routing read selected the solo lock order", async () => {
  const { api, owner, invitation } = await harness.room();
  const opponent = await harness.account(api);
  const joined = await harness.join(api, opponent.cookie, invitation, randomUUID());
  const games = createTestGameService(
    api,
    {},
    {
      ...api.repository,
      write: (action) =>
        api.repository.write((tx) =>
          action({ ...tx, getGameMode: async () => "ai_vs_ai" as const }),
        ),
    },
  );
  await expect(games.move(owner.principal, command(joined.snapshot, "e2e4"))).rejects.toMatchObject(
    { code: "FORBIDDEN" },
  );
});

it("projects both current account names with the seats and reads room metadata once", async () => {
  const { api, owner, invitation } = await harness.room();
  const opponent = await harness.account(api);
  const joined = await harness.join(api, opponent.cookie, invitation, randomUUID());
  const rooms = createRoomService(api.repository);

  const reads = await countReads(async () => {
    const view = await rooms.read(owner.principal, joined.snapshot.gameId);
    expect(view.snapshot).toEqual(joined.snapshot);
    expect(view.players).toEqual(joined.players);
  });
  // One profile check for gameplay eligibility and one join for both names.
  expect(reads).toMatchObject({ rooms: 1, profiles: 2, game_participants: 1 });
});

it("checks current access and both seats without reading moves on an unchanged socket", async () => {
  const { api, owner, invitation } = await harness.room();
  const opponent = await harness.guest(api);
  const joined = await harness.join(api, opponent.cookie, invitation, randomUUID());
  const { gameId, version } = joined.snapshot;
  const presence = createRoomPresence(() => undefined);
  const frames: RoomServerMessage[] = [];
  let delivered = Promise.withResolvers<void>();
  const rooms = createRoomService(api.repository);
  const sync = createRoomSynchronization({
    rooms,
    principal: owner.principal,
    gameId,
    presence,
    deliveryMs: 3000,
    synchronized: () => undefined,
    send(frame) {
      frames.push(frame);
      if (frame.type === "revision") delivered.resolve();

      return true;
    },
    close(_code, frame) {
      if (frame) frames.push(frame);
      delivered.resolve();
    },
  });
  const refresh = () =>
    countReads(async () => {
      delivered = Promise.withResolvers<void>();
      sync.refresh(true);
      await delivered.promise;
    });

  try {
    expect((await refresh()).moves).toBe(1);
    expect(frames[0]).toMatchObject({ type: "snapshot", room: { snapshot: joined.snapshot } });
    frames.length = 0;
    const leave = presence.join(gameId, "black");
    const reads = await refresh();
    expect(frames).toMatchObject([
      { type: "presence", online: { white: true, black: true } },
      { type: "revision", version },
    ]);
    expect(reads.moves).toBeUndefined();
    expect(reads).toMatchObject({ games: 1, game_participants: 1, profiles: 1 });
    frames.length = 0;
    // Restore the previous username between change detection and full restoration.
    const rename = (username: string) =>
      api.database.db
        .update(profiles)
        .set({ username, usernameNormalized: username.toLowerCase() })
        .where(eq(profiles.userId, owner.principal.userId));
    if (joined.players.white.kind !== "account") throw new Error("Expected account");
    const original = joined.players.white.username;
    await rename("TemporaryOwner");
    const read = rooms.read.bind(rooms);
    vi.spyOn(rooms, "read").mockImplementationOnce(async (...args) => {
      await rename(original);

      return read(...args);
    });
    expect((await refresh()).moves).toBe(1);
    expect(frames).toEqual([{ protocol: 1, type: "revision", gameId, version }]);
    frames.length = 0;
    leave();
    await api.database.db
      .delete(authSessions)
      .where(eq(authSessions.id, owner.principal.sessionId));
    await refresh();
    expect(frames).toEqual([{ protocol: 1, type: "access_lost" }]);
  } finally {
    sync.stop();
  }
});

it("routes an HTTP room move through the shared gate without a second mode lookup", async () => {
  const { api, owner, invitation } = await harness.room();
  const opponent = await harness.guest(api);
  const { snapshot } = await harness.join(api, opponent.cookie, invitation, randomUUID());
  const reads = await countReads(async () => {
    const response = await harness.post(
      api,
      owner.cookie,
      `/games/${snapshot.gameId}/moves`,
      command(snapshot, "e2e4"),
    );
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      version: snapshot.version + 1,
      moves: [{ uci: "e2e4" }],
    });
  });
  expect(reads.games).toBe(2);
});
