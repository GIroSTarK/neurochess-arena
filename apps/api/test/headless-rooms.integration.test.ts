import { randomUUID } from "node:crypto";

import type { RoomServerMessage, RoomView } from "@neurochess/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AUTH_COOKIE_PREFIX } from "../src/auth/constants.js";

import { ClientHarness, revision } from "./headless-client.js";
import { command } from "./helpers.js";

const harness = new ClientHarness();
afterEach(async () => {
  vi.restoreAllMocks();
  await harness.dispose();
});

type Page = Awaited<ReturnType<ClientHarness["client"]>>;

function watch({ client, lifetime }: Page, gameId: string) {
  const frames: RoomServerMessage["type"][] = [];
  let view: RoomView | undefined;
  let disconnected = false;
  lifetime.signal.addEventListener(
    "abort",
    () => {
      view = undefined;
    },
    { once: true },
  );
  const close = client.rooms.connect(gameId, {
    message(frame) {
      frames.push(frame.type);
      if ("room" in frame) view = frame.room;
    },
    disconnected() {
      disconnected = true;
    },
  });

  return {
    frames,
    close,
    get view() {
      return view;
    },
    get disconnected() {
      return disconnected;
    },
    async synced(version: number) {
      await expect.poll(() => view?.snapshot.version, { timeout: 3000 }).toBe(version);
      expect(frames[0]).toBe("snapshot");

      return view!;
    },
    async lost() {
      await expect.poll(() => lifetime.signal.aborted).toBe(true);
      expect(frames.at(-1)).toBe("access_lost");
      expect(view).toBeUndefined();
    },
  };
}

describe("headless room participants over HTTP and WebSocket", () => {
  it("recovers the original guest seat through session observation after an invalid account cookie", async () => {
    const api = await harness.start();
    const owner = await harness.client(api, await harness.account(api));
    const guest = await harness.client(api);
    const { gameId, invitation } = await harness.room(owner.client);
    const joined = await guest.client.rooms.join({ invitation, commandId: randomUUID() });
    const original = guest.session.cookie;
    const stale = `${AUTH_COOKIE_PREFIX}.session_token=invalid`;
    guest.session.cookie = `${original}; __Secure-${stale}; ${stale}`;
    const blocked = await api.app.inject({
      url: `/rooms/${gameId}`,
      headers: {
        cookie: guest.session.cookie,
        "x-forwarded-for": "192.0.2.1",
        "x-neurochess-identity": "guest",
        "x-neurochess-expected-account": "guest",
      },
    });
    expect(blocked.statusCode).toBe(401);
    const returning = await harness.client(api, guest.session);
    expect(returning.session.cookie === original).toBe(true);
    expect(await returning.client.rooms.read(gameId)).toEqual(joined);
    expect(await watch(returning, gameId).synced(1)).toEqual(joined);
  });

  it("recovers guest admission, concurrent commands, missed publication, reconnection and API shutdown", async () => {
    const api = await harness.start({ roomRealtimeLimits: { reconciliationMs: 150 } });
    const owner = await harness.client(api, await harness.account(api));
    const guest = await harness.client(api);
    const { gameId, invitation } = await harness.room(owner.client);
    await expect(guest.client.rooms.read(gameId)).rejects.toMatchObject({ status: 404 });
    const outsider = await harness.client(api, await harness.account(api));
    const denied = watch(outsider, gameId);
    await denied.lost();
    expect(denied.frames).toEqual(["access_lost"]);
    const ownerSocket = watch(owner, gameId);
    expect(await ownerSocket.synced(0)).toMatchObject({
      state: "waiting",
      viewer: { isOwner: true },
    });
    expect(await guest.client.rooms.resolve(invitation)).toEqual({ status: "joinable" });
    const join = { commandId: randomUUID(), invitation };
    guest.loseReply("/rooms/join");
    await expect(guest.client.rooms.join(join)).rejects.toMatchObject({ kind: "network" });
    const joined = await guest.client.rooms.join(join);
    expect(joined).toMatchObject({
      snapshot: { gameId, version: 1, state: "active", moves: [] },
      viewer: { color: "black", isOwner: false },
      players: { black: { kind: "guest" } },
    });
    expect((await ownerSocket.synced(1)).snapshot).toEqual(joined.snapshot);
    const guestSocket = watch(guest, gameId);
    expect(await guestSocket.synced(1)).toEqual(joined);

    const tab = await harness.client(api, owner.session);
    const move = command(joined.snapshot, "e2e4");
    const results = await Promise.allSettled([
      owner.client.games.move(move),
      tab.client.games.move(move),
    ]);
    const accepted = (await guestSocket.synced(2)).snapshot;
    expect(accepted.moves.map((m) => m.uci)).toEqual(["e2e4"]);
    expect(results).toContainEqual({ status: "fulfilled", value: accepted });
    expect(results.find((result) => result.status === "rejected")?.reason).toMatchObject({
      kind: "api",
      status: 409,
      code: "GAME_CONFLICT",
      currentSnapshot: accepted,
    });
    expect((await ownerSocket.synced(2)).snapshot).toEqual(accepted);

    guestSocket.close();
    const publish = vi.spyOn(api.roomEvents, "publish").mockImplementation(() => undefined);
    const reply = await guest.client.games.move(command(accepted, "e7e5"));
    expect(publish).toHaveBeenCalledWith(gameId);
    expect((await ownerSocket.synced(3)).snapshot).toEqual(reply);
    expect(ownerSocket.frames.filter((type) => type === "snapshot").length).toBeGreaterThanOrEqual(
      2,
    );
    publish.mockRestore();
    const reconnect = watch(guest, gameId);
    expect(await reconnect.synced(3)).toEqual(await guest.client.rooms.read(gameId));
    expect(reconnect.view?.snapshot).toEqual(reply);

    await harness.close(api);
    await expect.poll(() => ownerSocket.disconnected && reconnect.disconnected).toBe(true);
    const next = await harness.start();
    const returningOwner = await harness.client(next, owner.session);
    const returningGuest = await harness.client(next, guest.session);
    const opponent = watch(returningGuest, gameId);
    expect((await watch(returningOwner, gameId).synced(3)).snapshot).toEqual(reply);
    expect((await opponent.synced(3)).snapshot).toEqual(reply);
    const aborted = await returningOwner.client.games.lifecycle({
      ...revision(reply),
      action: "abort",
    });
    expect((await opponent.synced(4)).snapshot).toEqual(aborted);
    expect(opponent.frames).toContain("update");
  });

  it("removes only one account's history and clears its private view on access loss", async () => {
    const api = await harness.start();
    const owner = await harness.client(api, await harness.account(api));
    const other = await harness.client(api, await harness.account(api));
    const { gameId, invitation } = await harness.room(owner.client);
    const join = { commandId: randomUUID(), invitation };
    const { snapshot } = await other.client.rooms.join(join);
    const socket = watch(other, gameId);
    expect(await socket.synced(1)).toMatchObject({ players: { black: { kind: "account" } } });
    const terminal = await other.client.games.lifecycle({
      ...revision(snapshot),
      action: "resign",
      losingColor: "black",
    });
    expect((await socket.synced(2)).snapshot).toEqual(terminal);
    const anotherTab = await harness.client(api, other.session);
    await anotherTab.client.history.deleteGame(gameId);
    await socket.lost();
    await expect(other.client.games.getDetails(gameId)).rejects.toMatchObject({
      kind: "cancelled",
    });
    await expect(anotherTab.client.games.replay(gameId)).rejects.toMatchObject({ status: 404 });
    await expect(anotherTab.client.rooms.join(join)).rejects.toMatchObject({
      kind: "api",
      status: 404,
      code: "NOT_FOUND",
    });
    expect((await anotherTab.client.history.list({ limit: 10 })).games).toEqual([]);
    expect((await owner.client.history.list({ limit: 10 })).games).toMatchObject([{ gameId }]);
    expect((await owner.client.games.replay(gameId)).snapshot).toEqual(terminal);
    expect((await owner.client.games.pgn(gameId)).pgn).toEqual(terminal.pgn);
  });

  it("notifies the surviving participant of an anonymized abort after owner deletion", async () => {
    const api = await harness.start();
    const owner = await harness.client(api, await harness.account(api));
    const other = await harness.client(api, await harness.account(api));
    const { gameId, invitation } = await harness.room(owner.client);
    await other.client.rooms.join({ commandId: randomUUID(), invitation });
    const left = watch(owner, gameId);
    const right = watch(other, gameId);
    await Promise.all([left.synced(1), right.synced(1)]);
    const settings = await harness.client(api, owner.session);
    await settings.client.auth.deleteAccount();
    await left.lost();
    const retained = await right.synced(2);
    expect(retained).toMatchObject({
      snapshot: { state: "aborted", result: "*" },
      players: { white: { kind: "deleted" }, black: { kind: "account" } },
      viewer: { isOwner: false },
    });
    expect((await other.client.games.replay(gameId)).snapshot).toEqual(retained.snapshot);
    expect(await other.client.games.unfinished()).toBeNull();
  });
});
