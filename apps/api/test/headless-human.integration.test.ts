import type { AiGameConfiguration, ChessColor, GameSnapshot } from "@neurochess/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { control, output, turnCommand, whiteAi } from "./ai-turn-helpers.js";
import { acquire, ClientHarness, revision, startGame } from "./headless-client.js";
import { command, FOOLS_MATE } from "./helpers.js";
import { createScriptedAdapter } from "./providers/scripted-adapter.js";
import { withTurnCatalog } from "./providers/turn-catalog.js";

const harness = new ClientHarness();
afterEach(() => harness.dispose());
const source = { apiKey: "opponent-fixture" };

async function setup(human: ChessColor, line: string[]) {
  const adapter = createScriptedAdapter({
    provider: "openai",
    moves: line.map((move) => output(move)),
  });
  const api = await harness.start({ aiAdapters: { openai: withTurnCatalog(adapter) } });
  const page = await harness.client(api);
  const configuration: AiGameConfiguration = {
    mode: "ai_vs_human",
    seats:
      human === "white"
        ? { white: { type: "human" }, black: whiteAi }
        : { white: whiteAi, black: { type: "human" } },
  };

  return { api, page, adapter, ...(await startGame(page.client, configuration)) };
}

describe.each(["white", "black"] as const)("headless human playing %s", (human) => {
  it("reconciles a lost human move, recovers on the AI turn and releases the slot after mate", async () => {
    const { api, page, snapshot, controllerId, adapter } = await setup(
      human,
      human === "white" ? ["e7e5", "d8h4"] : ["f2f3", "g2g4"],
    );
    const { games } = page.client;
    const { gameId } = snapshot;
    const position =
      human === "white" ? snapshot : await games.turn(turnCommand(snapshot, controllerId), source);
    expect(position.turn).toBe(human);
    expect((await games.getDetails(gameId)).capabilities).toMatchObject({
      canMove: true,
      canPause: true,
      canRequestAiTurn: false,
      canResign: true,
    });
    expect(adapter.moveCalls).toBe(human === "white" ? 0 : 1);
    const illegal = command(position, human === "white" ? "e2e5" : "e7e4");
    await expect(games.move(illegal)).rejects.toMatchObject({
      kind: "api",
      status: 422,
      code: "ILLEGAL_MOVE",
    });
    expect(await games.getSnapshot(gameId)).toEqual(position);

    const paused = await games.lifecycle(control(position, "pause", controllerId));
    expect(paused).toMatchObject({ state: "paused", turn: human, legalMoves: [] });
    expect((await games.getDetails(gameId)).capabilities).toMatchObject({
      canMove: false,
      canResume: true,
      canStep: false,
      canResign: true,
    });
    const resumed = await games.lifecycle(control(paused, "resume", controllerId));
    const move = command(resumed, FOOLS_MATE[position.moves.length]!);
    page.loseReply(`/games/${gameId}/moves`);
    await expect(games.move(move)).rejects.toMatchObject({ kind: "network" });
    const current = await games.getSnapshot(gameId);
    expect(current.version).toBe(move.expectedVersion + 1);
    expect(current.moves.map((m) => m.uci)).toEqual(FOOLS_MATE.slice(0, position.moves.length + 1));
    expect(current.turn).not.toBe(human);
    page.lifetime.abort();

    const { client } = await harness.client(api, page.session);
    expect((await client.games.unfinished())?.snapshot).toEqual(current);
    const recovered = await client.games.lifecycle({ ...revision(current), action: "pause" });
    const lease = await acquire(client, recovered);
    expect(adapter.moveCalls).toBe(human === "white" ? 0 : 1);
    let next = await client.games.lifecycle(control(recovered, "resume", lease));

    for (const uci of FOOLS_MATE.slice(current.moves.length)) {
      next =
        next.turn === human
          ? await client.games.move(command(next, uci))
          : await client.games.turn(turnCommand(next, lease), source);
    }

    expect(next.moves.map((m) => m.uci)).toEqual(FOOLS_MATE);
    expect(next).toMatchObject({
      state: "completed",
      result: "0-1",
      terminationReason: "checkmate",
    });
    expect(adapter.moveCalls).toBe(2);
    expect(await client.games.unfinished()).toBeNull();
    expect((await client.games.pgn(gameId)).pgn).toContain("1. f3 e5 2. g4 Qh4# 0-1");
  });

  it("offers four promotions, accepts the chosen piece and permits only self-resignation", async () => {
    const line = ["a2a4", "h7h5", "a4a5", "h5h4", "a5a6", "h4h3", "a6b7", "h3g2", "b7a8n", "g2h1r"];
    const humanIndex = human === "white" ? 0 : 1;
    const { page, snapshot, controllerId, adapter } = await setup(
      human,
      line.filter((_, index) => index % 2 !== humanIndex),
    );
    const { games } = page.client;
    let current: GameSnapshot = snapshot;

    for (const uci of line.slice(0, 9 + humanIndex)) {
      if (current.turn === human) {
        if (uci.length === 5) {
          const prefix = uci.slice(0, 4);
          expect(current.legalMoves.filter((move) => move.startsWith(prefix)).sort()).toEqual(
            ["b", "n", "q", "r"].map((suffix) => prefix + suffix),
          );
        }

        current = await games.move(command(current, uci));
      } else {
        current = await games.turn(turnCommand(current, controllerId), source);
      }

      expect(current.moves.at(-1)?.uci).toBe(uci);
    }

    expect(current.moves.at(-1)?.san).toContain(human === "white" ? "=N" : "=R");
    await expect(
      games.lifecycle({ ...revision(current), action: "resign", losingColor: current.turn }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(await games.getSnapshot(snapshot.gameId)).toEqual(current);
    const resigned = await games.lifecycle({
      ...revision(current),
      action: "resign",
      losingColor: human,
    });
    expect(resigned).toMatchObject({
      state: "completed",
      result: human === "white" ? "0-1" : "1-0",
      terminationReason: "human_resignation",
    });
    expect(await games.unfinished()).toBeNull();
    expect(adapter.moveCalls).toBe(4 + humanIndex);
  });
});
