import { randomUUID } from "node:crypto";

import { gameDetailsSchema, type GameSnapshot, gameSnapshotSchema } from "@neurochess/contracts";
import { afterEach, describe, expect, it } from "vitest";

import {
  aiMatch,
  control,
  gatedAdapter,
  humanMatch,
  output,
  turnCommand,
} from "./ai-turn-helpers.js";
import { ClientHarness, revision, startGame } from "./headless-client.js";
import { command } from "./helpers.js";
import { withTurnCatalog } from "./providers/turn-catalog.js";

const harness = new ClientHarness();
afterEach(() => harness.dispose());

const none = {
  canMove: false,
  canPause: false,
  canResume: false,
  canStep: false,
  canRequestAiTurn: false,
  canAbort: false,
  canResign: false,
  aiTurnInProgress: false,
  requiresRecovery: false,
};

describe("personal game actions", () => {
  it("omits capabilities by default and blocks a second AI dispatch at the same revision", async () => {
    const gate = gatedAdapter();
    const api = await harness.start({ aiAdapters: { openai: withTurnCatalog(gate.adapter) } });
    const { client, session } = await harness.client(api);
    const { games } = client;
    const { snapshot, controllerId } = await startGame(client, aiMatch);
    const { gameId } = snapshot;
    const response = await harness.get(api, session.cookie, `/games/${gameId}/details`);
    expect(response.statusCode).toBe(200);
    const details: unknown = response.json();
    expect(gameDetailsSchema.parse(details)).toStrictEqual(details);
    expect(details).toEqual({ snapshot, configuration: aiMatch });
    const active = { ...none, canPause: true, canAbort: true };
    expect(await games.getDetails(gameId)).toEqual({
      snapshot,
      configuration: aiMatch,
      capabilities: { ...active, canRequestAiTurn: true },
    });
    const other = await harness.client(api);
    await expect(other.client.games.getDetails(gameId)).rejects.toMatchObject({ status: 404 });
    const play = () =>
      games.turn(turnCommand(snapshot, controllerId), { apiKey: "fixture-white-key" });
    const pending = play();
    try {
      await Promise.race([gate.entered, pending]);
      expect(await games.getDetails(gameId)).toEqual({
        snapshot,
        configuration: aiMatch,
        capabilities: { ...active, aiTurnInProgress: true },
      });
      await expect(play()).rejects.toMatchObject({ code: "AI_TURN_IN_PROGRESS" });
    } finally {
      gate.resolve(output("e2e4"));
    }
    const moved = await pending;
    const paused = await games.lifecycle(control(moved, "pause", controllerId));
    expect((await games.getDetails(gameId)).capabilities).toEqual({
      ...none,
      canResume: true,
      canStep: true,
      canAbort: true,
    });
    await games.lifecycle(control(paused, "abort", controllerId));
    expect((await games.getDetails(gameId)).capabilities).toEqual(none);
    expect(gate.adapter.moveCalls).toBe(1);
  });

  it("allows self-resignation off turn but never a human move or resignation for an AI", async () => {
    const api = await harness.start();
    const { client } = await harness.client(api);
    const { games } = client;
    const { snapshot, controllerId } = await startGame(client, humanMatch);
    const { gameId } = snapshot;
    const owner = { ...none, canResign: true, canAbort: true };
    expect((await games.getDetails(gameId)).capabilities).toEqual({
      ...owner,
      canPause: true,
      canRequestAiTurn: true,
    });
    await expect(games.move(command(snapshot, "e2e4"))).rejects.toMatchObject({ status: 403 });
    const paused = await games.lifecycle(control(snapshot, "pause", controllerId));
    expect((await games.getDetails(gameId)).capabilities).toEqual({
      ...owner,
      canResume: true,
      canStep: true,
    });
    const resign = (losingColor: "white" | "black") =>
      games.lifecycle({ ...revision(paused), action: "resign", losingColor });
    await expect(resign("white")).rejects.toMatchObject({ status: 403 });
    await resign("black");
    expect((await games.getDetails(gameId)).capabilities).toEqual(none);
  });

  it("separates the waiting owner's controls from each joined participant's seat", async () => {
    const api = await harness.start();
    const { client: owner } = await harness.client(api, await harness.account(api));
    const { client: guest, session } = await harness.client(api);
    const { gameId, invitation } = await harness.room(owner);
    expect((await owner.games.getDetails(gameId)).capabilities).toEqual({
      ...none,
      canAbort: true,
    });
    await expect(guest.games.getDetails(gameId)).rejects.toMatchObject({ status: 404 });
    const { snapshot } = await guest.rooms.join({ commandId: randomUUID(), invitation });
    const player = { ...none, canResign: true };
    expect((await owner.games.getDetails(gameId)).capabilities).toEqual({
      ...player,
      canMove: true,
      canAbort: true,
    });
    expect((await guest.games.getDetails(gameId)).capabilities).toEqual(player);
    const forged = await harness.post(api, session.cookie, `/games/${gameId}/lifecycle`, {
      ...revision(snapshot),
      action: "abort",
      capabilities: { ...player, canAbort: true },
    });
    expect(forged.statusCode).toBe(400);
    await expect(
      guest.games.lifecycle({ ...revision(snapshot), action: "abort" }),
    ).rejects.toMatchObject({ status: 403 });
    await owner.games.move(command(snapshot, "e2e4"));
    expect((await guest.games.getDetails(gameId)).capabilities).toEqual({
      ...player,
      canMove: true,
    });
    expect((await owner.games.getDetails(gameId)).capabilities).toEqual({
      ...player,
      canAbort: true,
    });
    await expect(owner.games.move(command(snapshot, "d2d4"))).rejects.toMatchObject({
      code: "GAME_CONFLICT",
    });
  });

  it("grants both Sandbox seats only to the owning guest on an enabled server", async () => {
    const api = await harness.start({ sandboxEnabled: true });
    const { client, session } = await harness.client(api);
    const created = await harness.post(api, session.cookie, "/sandbox/games", {});
    expect(created.statusCode).toBe(201);
    const initial = gameSnapshotSchema.parse(created.json());
    const { games } = client;
    const read = async (snapshot: GameSnapshot) => {
      const details = await games.getDetails(snapshot.gameId);
      expect(details.snapshot).toEqual(snapshot);
      expect(details.configuration).toBeNull();
      return details.capabilities;
    };
    const active = { ...none, canMove: true, canPause: true, canResign: true, canAbort: true };
    expect(await read(initial)).toEqual(active);
    const other = await harness.client(api);
    await expect(other.client.games.getDetails(initial.gameId)).rejects.toMatchObject({
      status: 404,
    });
    const moved = await games.move(command(initial, "e2e4"));
    expect(await read(moved)).toEqual(active);
    const paused = await games.lifecycle({ ...revision(moved), action: "pause" });
    expect(await read(paused)).toEqual({
      ...none,
      canResume: true,
      canResign: true,
      canAbort: true,
    });
    const disabled = await harness.start();
    const returning = await harness.client(disabled, session);
    await expect(returning.client.games.getDetails(initial.gameId)).rejects.toMatchObject({
      status: 404,
    });
  });
});
