import type { GameSnapshot } from "@neurochess/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiFailure } from "../api/failures";
import { FOOLS_MATE, snapshot } from "../test/fixtures";
import { cleanupMatches, matchDetails, matchHarness } from "../test/match-session";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanupMatches();
  vi.useRealTimers();
});

describe("MatchCommands", () => {
  it.each([
    ["abort", "an accepted AI move", snapshot(["e2e4"])],
    [
      "abort",
      "recovery in another tab",
      snapshot([], { state: "paused", version: 1, legalMoves: [] }),
    ],
    ["pause", "an accepted AI move", snapshot(["e2e4"])],
  ] as const)("requires a new %s decision after racing %s", async (action, race, current) => {
    const details = matchDetails();
    const h = matchHarness(details);
    h.keys();
    const turn = Promise.withResolvers<GameSnapshot>();
    h.api.turn.mockReturnValueOnce(turn.promise);
    const starting = h.session.created(details);
    await vi.advanceTimersByTimeAsync(0);
    h.seed(current);
    await h.commands.lifecycle(action);
    await h.commands.retryControl();
    expect(h.api.lifecycle).toHaveBeenCalledTimes(1);
    expect(h.store.get()).toMatchObject({
      details: { snapshot: current },
      pendingControl: false,
      phase: "uncertain",
      issue: { kind: "notice", code: "conflict" },
    });
    if (race === "an accepted AI move") turn.resolve(current);
    else turn.reject(new ApiFailure("api", "GAME_CONFLICT", { currentSnapshot: current }));
    await starting;
    await vi.advanceTimersByTimeAsync(6000);
    expect(h.api.turn).toHaveBeenCalledTimes(1);
    if (action === "abort") {
      await h.commands.lifecycle("abort");
      expect(h.api.lifecycle.mock.calls[1]?.[0]).toMatchObject({ expectedVersion: 1, action });
      expect(h.store.snapshot().state).toBe("aborted");
    }
  });

  it("drops a conflicted human move even if a subsequent read would fail", async () => {
    const details = matchDetails("white");
    const h = matchHarness(details);
    h.keys();
    await h.session.created(details);
    const current = snapshot(["d2d4", "d7d5"]);
    h.seed(current);
    h.api.move.mockRejectedValueOnce(
      new ApiFailure("api", "GAME_CONFLICT", { currentSnapshot: current }),
    );
    h.api.snapshot.mockRejectedValueOnce(new ApiFailure("network"));
    await h.commands.move("e2e4");
    expect(h.store.get()).toMatchObject({ details: { snapshot: current }, pendingMove: false });
    await h.commands.retryMove();
    expect(h.api.move).toHaveBeenCalledTimes(1);
    expect(h.api.turn).not.toHaveBeenCalled();
  });

  it("retires a rejected Resume when another tab changes the paused revision", async () => {
    const h = matchHarness();
    await h.enter();
    h.keys();
    h.seats.refresh();
    const newer = snapshot([], { version: 2, state: "paused", legalMoves: [] });
    h.api.lifecycle.mockImplementationOnce(async () => {
      h.seed(newer);
      throw new ApiFailure("api", "GAME_CONFLICT", { currentSnapshot: newer });
    });
    await h.runner.resume();
    expect(h.store.get()).toMatchObject({ details: { snapshot: newer }, pendingControl: false });
    await h.commands.retryControl();
    expect(h.api.lifecycle).toHaveBeenCalledTimes(2);
    expect(h.api.turn).not.toHaveBeenCalled();
  });

  it("stops recovery at a terminal conflict even after another tab paused first", async () => {
    const h = matchHarness();
    const paused = snapshot([], { state: "paused", version: 1, legalMoves: [] });
    const terminal = snapshot(FOOLS_MATE, { version: 6 });
    h.api.lifecycle
      .mockRejectedValueOnce(new ApiFailure("api", "GAME_CONFLICT", { currentSnapshot: paused }))
      .mockImplementationOnce(async () => {
        h.seed(terminal);
        throw new ApiFailure("api", "GAME_CONFLICT", { currentSnapshot: terminal });
      });
    await h.enter();
    expect(h.api.lifecycle.mock.calls.map(([command]) => command.expectedVersion)).toEqual([0, 1]);
    for (const [command] of h.api.lifecycle.mock.calls) {
      expect(command.action).toBe("pause");
      expect(command).not.toHaveProperty("controllerId");
    }
    expect(h.store.get()).toMatchObject({
      phase: "ready",
      pendingControl: false,
      details: { snapshot: terminal },
      issue: null,
    });
    expect(h.api.turn).not.toHaveBeenCalled();
  });

  it("retains an uncertain human move verbatim and recovers paused after its explicit retry", async () => {
    const details = matchDetails("white");
    const h = matchHarness(details);
    h.keys();
    await h.session.created(details);
    h.api.move.mockRejectedValueOnce(new ApiFailure("network"));
    await h.commands.move("e2e4");
    expect(h.store.get()).toMatchObject({ pendingMove: true, canMove: false, phase: "uncertain" });
    await h.commands.move("d2d4");
    h.api.move.mockImplementationOnce(async () => {
      const accepted = snapshot(["e2e4"]);
      h.seed(accepted);
      return accepted;
    });
    await h.commands.retryMove();
    expect(h.api.move.mock.calls[1]?.[0]).toEqual(h.api.move.mock.calls[0]?.[0]);
    expect(h.api.move).toHaveBeenCalledTimes(2);
    expect(h.store.get()).toMatchObject({
      pendingMove: false,
      pendingControl: false,
      canMove: false,
      details: { snapshot: { state: "paused" } },
    });
    expect(h.api.turn).not.toHaveBeenCalled();
  });

  it("bounds recovery conflicts to three attempts and retains the final pause for explicit retry", async () => {
    const h = matchHarness();
    h.api.lifecycle.mockImplementation(async (command) => {
      throw new ApiFailure("api", "GAME_CONFLICT", {
        currentSnapshot: snapshot([], { version: command.expectedVersion + 1 }),
      });
    });
    await h.enter();
    expect(h.api.lifecycle).toHaveBeenCalledTimes(3);
    expect(h.api.lifecycle.mock.calls.map(([command]) => command.expectedVersion)).toEqual([
      0, 1, 2,
    ]);
    expect(h.store.get()).toMatchObject({
      phase: "uncertain",
      pendingControl: true,
      canMove: false,
      busy: false,
    });
    const retained = h.store.getActivity().control;
    h.api.lifecycle.mockResolvedValueOnce(
      snapshot([], { state: "paused", version: 4, legalMoves: [] }),
    );
    await h.commands.retryControl();
    expect(h.api.lifecycle.mock.calls[3]?.[0]).toEqual(retained);
    expect(h.store.get()).toMatchObject({ phase: "ready", pendingControl: false });
  });

  it("fences inference after an accepted lifecycle command", async () => {
    const details = matchDetails();
    const h = matchHarness(details);
    h.keys();
    const turn = Promise.withResolvers<GameSnapshot>();
    h.api.turn.mockReturnValueOnce(turn.promise);
    const starting = h.session.created(details);
    await vi.advanceTimersByTimeAsync(0);
    await h.commands.lifecycle("pause");
    const accepted = h.store.get();
    expect(accepted).toMatchObject({
      thinking: false,
      pendingControl: false,
      details: { snapshot: { state: "paused" } },
    });
    expect(h.api.turn.mock.calls[0]?.[2].aborted).toBe(true);
    turn.resolve(snapshot(["e2e4"]));
    await starting;
    expect(h.store.get()).toBe(accepted);
  });
});
