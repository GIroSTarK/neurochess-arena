import type { AiControlledTurnCommand, GameInvocations, GameSnapshot } from "@neurochess/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AiRequestFailure } from "../api/ai-client";
import { ApiFailure, RequestRateLimitFailure } from "../api/failures";
import {
  estimatedCost,
  invocationRecords,
  pricedInvocationRecords,
  telemetryDetails,
} from "../test/ai-invocations";
import { OTHER_GAME_ID, snapshot } from "../test/fixtures";
import { cleanupMatches, matchDetails, matchHarness } from "../test/match-session";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanupMatches();
  vi.useRealTimers();
});

describe("InvocationFeed", () => {
  it("serializes one full manual refresh behind an unchanged conditional poll", async () => {
    const h = matchHarness(matchDetails("white"));
    await h.enter();
    await vi.advanceTimersByTimeAsync(0);
    const records = h.store.get().invocations!;
    const poll = Promise.withResolvers<GameInvocations>();
    const full = Promise.withResolvers<GameInvocations>();
    h.api.invocations
      .mockClear()
      .mockReturnValueOnce(poll.promise)
      .mockReturnValueOnce(full.promise);
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.api.invocations.mock.calls[0]![2]).toBe(records);
    const refresh = h.invocations.load();
    const duplicate = h.invocations.load();
    expect(h.store.get().invocationsLoading).toBe(true);
    expect(h.api.invocations).toHaveBeenCalledOnce();
    poll.resolve(records);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.api.invocations).toHaveBeenCalledTimes(2);
    expect(h.api.invocations.mock.calls[1]![2]).toBeUndefined();
    expect(h.store.get().invocationsLoading).toBe(true);
    const updated = { ...records, pauseReason: "manual" as const };
    full.resolve(updated);
    await Promise.all([refresh, duplicate]);
    expect(h.store.get().invocations).toBe(updated);
    expect(h.store.getInvocations().phase).toBe("idle");
  });

  it("drops a queued manual read when the game lifetime ends", async () => {
    const h = matchHarness();
    await h.enter();
    await vi.advanceTimersByTimeAsync(0);
    const records = h.store.get().invocations!;
    const poll = Promise.withResolvers<GameInvocations>();
    h.api.invocations.mockClear().mockReturnValueOnce(poll.promise);
    await vi.advanceTimersByTimeAsync(3000);
    const refresh = h.invocations.load();
    h.session.endLifetime();
    poll.resolve(records);
    await refresh;
    await vi.advanceTimersByTimeAsync(6000);
    expect(h.api.invocations).toHaveBeenCalledOnce();
    expect(h.store.get().invocations).toBeNull();
  });

  it("requires a full report after malformed telemetry until a successful replacement", async () => {
    const h = matchHarness();
    await h.enter();
    await vi.advanceTimersByTimeAsync(0);
    const records = h.store.get().invocations!;
    const replacement = { ...records };
    h.api.invocations
      .mockClear()
      .mockRejectedValueOnce(new ApiFailure("malformed"))
      .mockRejectedValueOnce(new ApiFailure("network"))
      .mockResolvedValue(replacement);
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.store.get().invocationsError).toBe(true);
    expect(h.store.get().invocations).toBe(records);
    await vi.advanceTimersByTimeAsync(9000);
    expect(h.api.invocations.mock.calls.map((call) => call[2])).toEqual([
      records,
      undefined,
      undefined,
      replacement,
    ]);
    expect(h.store.get().invocations).toBe(replacement);
    expect(h.store.get().invocationsError).toBe(false);
  });

  it("does not republish an unchanged idle report", async () => {
    const h = matchHarness();
    await h.enter();
    await vi.advanceTimersByTimeAsync(0);
    const before = h.store.getInvocations();
    h.api.invocations.mockResolvedValueOnce(before.records!);
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.store.getInvocations()).toBe(before);
  });

  it("uses the full replacement already received by a poll that overlaps a refresh", async () => {
    const h = matchHarness();
    await h.enter();
    await vi.advanceTimersByTimeAsync(0);
    const replacement = { ...h.store.get().invocations!, pauseReason: "manual" as const };
    const poll = Promise.withResolvers<GameInvocations>();
    h.api.invocations.mockClear().mockReturnValueOnce(poll.promise);
    await vi.advanceTimersByTimeAsync(3000);
    const refresh = h.invocations.load();
    poll.resolve(replacement);
    await refresh;
    expect(h.store.get().invocations).toBe(replacement);
    expect(h.api.invocations).toHaveBeenCalledOnce();
    expect(h.store.getInvocations().phase).toBe("idle");
  });

  it("shows a lost 422 on a newer pause without authorizing another step", async () => {
    const h = matchHarness(matchDetails("black"));
    await h.enter();
    h.seats.setKey("white", "white-fixture");
    const { gameId, version } = h.store.snapshot();
    const turn = invocationRecords().turns[0]!;
    const turns = [{ ...turn, acceptedMovePly: null, attempts: turn.attempts.slice(0, 2) }];
    h.api.invocations.mockResolvedValue({ gameId, version, turns, pauseReason: "provider_error" });
    await h.invocations.load();
    expect(h.store.get().issue?.kind).toBe("provider");

    h.api.turn.mockRejectedValueOnce(new ApiFailure("network"));
    await h.runner.step();
    expect(h.store.get().issue).toEqual({ kind: "notice", code: "uncertain" });
    h.seed(snapshot([], { version: version + 1, state: "paused", legalMoves: [] }));
    h.api.invocations.mockResolvedValue({
      gameId,
      version: version + 1,
      turns,
      pauseReason: "invalid_parameters",
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.store.get()).toMatchObject({
      phase: "uncertain",
      issue: { kind: "request", code: "AI_PARAMETERS_INVALID" },
    });
    await h.runner.step();
    await h.runner.resume();
    expect(h.api.turn).toHaveBeenCalledTimes(1);
    expect(h.api.lifecycle).toHaveBeenCalledTimes(1);
  });

  it("limits a received 422 to its committed revision across another tab's changes", async () => {
    const details = matchDetails();
    const h = matchHarness(details);
    h.keys();
    h.api.turn.mockRejectedValueOnce(new AiRequestFailure("AI_PARAMETERS_INVALID"));
    await h.session.created(details);
    const diagnosis = { kind: "request", code: "AI_PARAMETERS_INVALID" };
    expect(h.store.get().issue).toEqual(diagnosis);
    const { gameId } = details.snapshot;
    const paused = { state: "paused" as const, legalMoves: [] };
    h.seed(snapshot([], { ...paused, version: 1 }));
    h.api.invocations.mockResolvedValue({ gameId, version: 1, turns: [] });
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.store.get().issue).toEqual(diagnosis);

    h.seed(snapshot([], { version: 3 }));
    h.api.invocations.mockResolvedValue({ gameId, version: 3, turns: [] });
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.store.get()).toMatchObject({
      phase: "uncertain",
      details: { snapshot: { state: "active" } },
      issue: { kind: "notice", code: "uncertain" },
    });
    h.seed(snapshot([], { ...paused, version: 4 }));
    h.api.invocations.mockResolvedValue({ gameId, version: 4, turns: [], pauseReason: "manual" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.store.get()).toMatchObject({
      phase: "uncertain",
      invocations: { version: 4, pauseReason: "manual" },
      issue: { kind: "notice", code: "uncertain" },
    });
    expect(h.api.turn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["manual", null],
    ["step", null],
    ["unknown", null],
    [undefined, null],
    ["invalid_parameters", { kind: "request", code: "AI_PARAMETERS_INVALID" }],
    ["provider_error", { kind: "provider", color: "white", error: { code: "provider_quota" } }],
  ] as const)(
    "uses the current pause cause %s instead of guessing from the previous attempt",
    async (pauseReason, issue) => {
      const h = matchHarness();
      await h.enter();
      const { gameId, version } = h.store.snapshot();
      const turn = invocationRecords().turns[0]!;
      const records = {
        gameId,
        version,
        turns: [{ ...turn, acceptedMovePly: null, attempts: turn.attempts.slice(0, 2) }],
        ...(pauseReason ? { pauseReason } : {}),
      };
      h.api.invocations.mockResolvedValueOnce(records);
      await h.invocations.load();
      expect(h.store.get().issue).toEqual(issue ?? { kind: "notice", code: "recovered" });
      expect(h.api.turn).not.toHaveBeenCalled();
      h.session.adopt(snapshot([], { state: "paused", legalMoves: [], version: version + 1 }));
      expect(h.store.get().issue?.kind).not.toBe("provider");
      expect(h.store.get().issue).not.toMatchObject({ code: "AI_PARAMETERS_INVALID" });
    },
  );

  async function pendingTurn() {
    const details = { ...matchDetails(), snapshot: snapshot([], { version: 2 }) };
    const h = matchHarness(details);
    h.keys();
    const response = Promise.withResolvers<GameSnapshot>();
    h.api.turn.mockReturnValueOnce(response.promise);
    const started = h.session.created(details);
    await vi.advanceTimersByTimeAsync(0);
    return { h, response, started, command: h.api.turn.mock.calls[0]![0] };
  }

  function retryRecords({ gameId, expectedVersion, commandId }: AiControlledTurnCommand) {
    const turn = invocationRecords().turns[0]!;
    const invalid = { ...turn.attempts[0]!, commandId, expectedVersion, attemptNumber: 2 };
    const priorFailure = { ...turn.attempts[1]!, attemptNumber: 1 };
    const pending = {
      ...invalid,
      id: crypto.randomUUID(),
      attemptNumber: 3,
      outcome: "in_flight" as const,
      durationMs: null,
      error: null,
      usage: null,
    };
    return {
      gameId,
      version: expectedVersion,
      turns: [{ ...turn, acceptedMovePly: null, attempts: [priorFailure, invalid, pending] }],
    } satisfies GameInvocations;
  }

  it("observes the durable first and second retries of one pending command until its move arrives", async () => {
    const { h, response, started, command } = await pendingTurn();
    const records = retryRecords(command);
    h.api.invocations.mockResolvedValueOnce(records);
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.store.get().retry).toBe(1);

    const second = structuredClone(records);
    const turn = second.turns[0]!;
    turn.invalidOutputCount = 2;
    turn.attempts[2] = { ...turn.attempts[1]!, attemptNumber: 3, id: turn.attempts[2]!.id };
    // A read can land between committing the invalid output and starting the next invocation.
    h.api.invocations.mockResolvedValueOnce(second);
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.store.get().retry).toBe(2);
    expect(h.api.turn).toHaveBeenCalledOnce();

    const accepted = snapshot(["e2e4"], { version: command.expectedVersion + 1 });
    h.seed(accepted);
    h.session.adopt(accepted);
    expect(h.store.get()).toMatchObject({ retry: null, thinking: true, invocations: second });
    response.resolve(accepted);
    await started;
    expect(h.store.get().retry).toBeNull();
  });

  it("ignores a different turn, command or revision and completed provider failures", async () => {
    const { h, command } = await pendingTurn();
    const records = retryRecords(command);
    const turn = records.turns[0]!;
    const priorFailure = turn.attempts[0]!;
    const invalid = turn.attempts[1]!;
    const pending = turn.attempts[2]!;
    const providerError = {
      ...pending,
      outcome: priorFailure.outcome,
      error: priorFailure.error,
      durationMs: priorFailure.durationMs,
    };
    const previousCommand = [
      { ...invalid, commandId: priorFailure.commandId, expectedVersion: 0, attemptNumber: 1 },
      { ...priorFailure, attemptNumber: 2 },
    ];
    for (const unrelated of [
      { ...turn, ply: 3 },
      { ...turn, color: "black" as const },
      { ...turn, attempts: [priorFailure, { ...invalid, expectedVersion: 1 }] },
      { ...turn, attempts: [priorFailure, { ...invalid, commandId: crypto.randomUUID() }] },
      {
        ...turn,
        attempts: [priorFailure, invalid, { ...pending, commandId: crypto.randomUUID() }],
      },
      { ...turn, attempts: [priorFailure, invalid, providerError] },
      { ...turn, attempts: [...previousCommand, pending] },
    ]) {
      h.api.invocations.mockResolvedValueOnce({ ...records, turns: [unrelated] });
      await h.invocations.load();
      expect(h.store.get().retry).toBeNull();
    }

    for (const stale of [
      { ...records, gameId: OTHER_GAME_ID },
      { ...records, version: 1 },
    ]) {
      h.api.invocations.mockResolvedValueOnce(stale);
      await h.invocations.load();
      expect(h.store.get().retry).toBeNull();
    }

    h.api.invocations.mockResolvedValueOnce({
      ...records,
      turns: [
        {
          ...turn,
          invalidOutputCount: 2,
          attempts: [...previousCommand, { ...invalid, id: pending.id, attemptNumber: 3 }],
        },
      ],
    });
    await h.invocations.load();
    expect(h.store.get().retry).toBe(2);
    const late = Promise.withResolvers<GameInvocations>();
    h.api.invocations.mockReturnValueOnce(late.promise);
    const reading = h.invocations.load();
    await h.session.enter({ kind: "setup" });
    late.resolve(records);
    await reading;
    expect(h.store.get()).toMatchObject({ retry: null, details: null, invocations: null });
  });

  it("defers polling for Retry-After without pausing play or dispatching another turn", async () => {
    const h = matchHarness(matchDetails("white"));
    await h.enter();
    h.api.lifecycle.mockClear();
    const records = h.store.get().invocations;
    h.api.invocations.mockRejectedValueOnce(new RequestRateLimitFailure(30));
    await h.invocations.load();
    h.api.invocations.mockClear();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.api.invocations).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.api.invocations).toHaveBeenCalledOnce();
    expect(h.api.invocations.mock.calls[0]![2]).toBe(records);
    expect(h.api.turn).not.toHaveBeenCalled();
    expect(h.api.lifecycle).not.toHaveBeenCalled();
  });
  it("keeps the last telemetry status throughout each same-revision poll", async () => {
    const h = matchHarness(matchDetails("white"));
    await h.enter();
    await vi.advanceTimersByTimeAsync(0);
    const records = h.store.get().invocations!;
    const loadingStates: boolean[] = [];
    const unsubscribe = h.store.subscribe(() => {
      loadingStates.push(h.store.get().invocationsLoading);
    });
    try {
      const first = Promise.withResolvers<GameInvocations>();
      h.api.invocations.mockReturnValueOnce(first.promise);
      await vi.advanceTimersByTimeAsync(3000);
      first.reject(new ApiFailure("network"));
      await vi.advanceTimersByTimeAsync(0);
      expect(h.store.get()).toMatchObject({ invocations: records, invocationsError: true });

      const retry = Promise.withResolvers<GameInvocations>();
      h.api.invocations.mockReturnValueOnce(retry.promise);
      await vi.advanceTimersByTimeAsync(3000);
      expect(h.store.get().invocationsError).toBe(true);
      expect(h.api.invocations.mock.calls.at(-1)![2]).toBe(records);
      retry.resolve(records);
      await vi.advanceTimersByTimeAsync(0);
      expect(h.store.get().invocationsError).toBe(false);
      expect(h.store.getInvocations().phase).toBe("idle");
      expect(loadingStates).not.toContain(true);
    } finally {
      unsubscribe();
    }
  });
  it("refreshes a late discarded estimate at the same terminal revision without dispatching a turn", async () => {
    const details = {
      ...telemetryDetails,
      snapshot: snapshot(["e2e4", "e7e5"], {
        state: "aborted",
        terminationReason: "aborted",
        legalMoves: [],
      }),
    };
    const records = pricedInvocationRecords();
    const first = records.turns[0]!.attempts[0]!;
    records.turns.push({
      id: crypto.randomUUID(),
      ply: 3,
      color: "white",
      acceptedMovePly: null,
      invalidOutputCount: 0,
      attempts: [
        {
          ...first,
          id: crypto.randomUUID(),
          outcome: "interrupted",
          error: null,
          durationMs: null,
          usage: null,
          cost: { status: "unavailable", reason: "dispatch_unknown" },
        },
      ],
    });
    const h = matchHarness(details);
    h.api.invocations.mockResolvedValue(records);
    await h.enter();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.store.get().invocations?.turns[2]!.attempts[0]!.cost).toEqual({
      status: "unavailable",
      reason: "dispatch_unknown",
    });
    const updated = structuredClone(records);
    const late = updated.turns[2]!.attempts[0]!;
    Object.assign(late, {
      outcome: "discarded",
      durationMs: 900,
      cost: estimatedCost("0.000000000009", late),
    });
    h.api.invocations.mockResolvedValue(updated);
    await h.invocations.load();
    expect(h.store.get().invocations?.turns[2]!.attempts[0]!.cost).toMatchObject({
      status: "estimated",
      amount: "0.000000000009",
    });
    expect(h.store.get().details?.snapshot).toEqual(details.snapshot);
    expect(h.api.turn).not.toHaveBeenCalled();
  });

  it("cannot restore private cost data from a read completed after an identity lifetime ends", async () => {
    const h = matchHarness(telemetryDetails);
    await h.enter();
    const old = Promise.withResolvers<GameInvocations>();
    h.api.invocations.mockReturnValueOnce(old.promise);
    const reading = h.invocations.load();
    await h.session.enter({ kind: "setup" });
    old.resolve({ ...pricedInvocationRecords(), version: 3 });
    await reading;
    expect(h.store.get()).toMatchObject({ phase: "setup", details: null, invocations: null });
  });
  it("retains received totals across revisions and a failed refresh", async () => {
    const h = matchHarness(telemetryDetails);
    await h.enter();
    const records = { ...invocationRecords(), version: 3 };
    h.api.invocations.mockResolvedValueOnce(records);
    await h.invocations.load();
    const refresh = Promise.withResolvers<GameInvocations>();
    h.api.invocations.mockReturnValueOnce(refresh.promise);
    const next = { ...h.store.snapshot(), version: 4 };
    h.seed(next);
    h.session.adopt(next);
    expect(h.store.get()).toMatchObject({
      invocations: records,
      invocationsMoveCount: 2,
      invocationsLoading: true,
    });
    refresh.reject(new ApiFailure("network"));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.store.get()).toMatchObject({
      invocations: records,
      invocationsMoveCount: 2,
      invocationsLoading: false,
      invocationsError: true,
    });
    expect(h.api.turn).not.toHaveBeenCalled();
  });

  it("shows pending details for a new move after the preceding telemetry read failed", async () => {
    const h = matchHarness(matchDetails("white"));
    await h.enter();
    await vi.advanceTimersByTimeAsync(0);
    h.api.invocations.mockRejectedValueOnce(new ApiFailure("network"));
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.store.get().invocationsError).toBe(true);

    const next = snapshot(["e2e4"], { version: h.store.snapshot().version + 1 });
    h.seed(next);
    h.session.adopt(next);
    expect(h.store.get()).toMatchObject({ invocationsLoading: true, invocationsError: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.store.get().invocations?.version).toBe(next.version);
  });

  it("ignores a superseded read's access failure without clearing the current game", async () => {
    const h = matchHarness(matchDetails("white"));
    await h.enter();
    const old = Promise.withResolvers<GameInvocations>();
    h.api.invocations.mockReturnValueOnce(old.promise);
    const reading = h.invocations.load();
    const next = snapshot([], { version: 2, state: "paused", legalMoves: [] });
    h.seed(next);
    h.session.adopt(next);
    old.reject(new ApiFailure("api", "FORBIDDEN"));
    await reading;
    await vi.advanceTimersByTimeAsync(0);
    expect(h.store.get()).toMatchObject({
      phase: "ready",
      details: { snapshot: next },
      invocations: { version: 2 },
    });
  });

  it("polls human-turn records without dispatch and clears private data on access loss", async () => {
    const details = matchDetails("white");
    const h = matchHarness(details);
    h.keys();
    await h.session.created(details);
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.api.invocations).toHaveBeenCalledTimes(2);
    expect(h.store.get().canMove).toBe(true);
    h.api.invocations.mockRejectedValueOnce(new ApiFailure("api", "PROFILE_REQUIRED"));
    await h.invocations.load();
    const denied = h.store.get();
    expect(denied).toMatchObject({
      phase: "unavailable",
      details: null,
      invocations: null,
      keys: { white: false, black: false },
      canMove: false,
    });
    await vi.advanceTimersByTimeAsync(9000);
    expect(h.store.get()).toBe(denied);
    expect(h.api.turn).not.toHaveBeenCalled();
    expect(h.api.bootstrap).not.toHaveBeenCalled();
  });
});
