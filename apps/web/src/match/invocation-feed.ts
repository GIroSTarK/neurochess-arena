import type { GameSnapshot } from "@neurochess/contracts";

import { ApiFailure, RequestRateLimitFailure } from "../api/failures";
import { isTerminal } from "../gameplay/snapshot";

import type { MatchContext } from "./context";
import { emptyInvocations } from "./state";

interface InvocationRead {
  controller: AbortController;
  foreground: boolean;
  done?: Promise<void>;
}

export class InvocationFeed {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private request: InvocationRead | null = null;
  private requireFullReport = false;
  constructor(private readonly context: MatchContext) {}
  cancel() {
    clearTimeout(this.timer);
    this.request?.controller.abort();
    this.request = null;
    this.requireFullReport = false;
  }
  clear() {
    this.cancel();
    this.context.store.setInvocations(emptyInvocations);
  }
  async load(mode: "foreground" | "background" = "foreground") {
    const { store } = this.context;
    const lifetime = this.context.signal();
    const details = store.get().details;
    if (!lifetime || !details?.configuration) return;
    const pending = this.request;
    const request: InvocationRead = pending ?? {
      controller: new AbortController(),
      foreground: false,
    };
    this.request = request;
    if (mode === "foreground") {
      request.foreground = true;
      const previous = store.getInvocations();
      if (previous.phase !== "loading") store.setInvocations({ ...previous, phase: "loading" });
    }
    if (!pending) request.done = this.read(request, lifetime, details.snapshot);
    return request.done;
  }
  private async read(request: InvocationRead, lifetime: AbortSignal, snapshot: GameSnapshot) {
    const { api, store, live, adopt, accessLost } = this.context;
    clearTimeout(this.timer);
    const previous = store.getInvocations();
    const signal = AbortSignal.any([lifetime, request.controller.signal]);
    const current = () =>
      live(signal) &&
      this.request === request &&
      store.get().details?.snapshot.gameId === snapshot.gameId &&
      store.get().details?.snapshot.version === snapshot.version;
    let nextPollMs = 3000;
    try {
      const cached =
        !request.foreground &&
        !this.requireFullReport &&
        previous.records?.version === snapshot.version
          ? previous.records
          : undefined;
      let records = await api.invocations(snapshot.gameId, signal, cached);
      if (!current()) return;
      // A manual refresh can join a poll while its response is in flight. An
      // unchanged acknowledgement cannot satisfy that request for a full report.
      if (cached && request.foreground && records === cached) {
        records = await api.invocations(snapshot.gameId, signal);
        if (!current()) return;
      }
      if (records.gameId !== snapshot.gameId || records.version < snapshot.version) {
        throw new ApiFailure("malformed");
      }
      if (records.version > snapshot.version) {
        const latest = await api.snapshot(snapshot.gameId, signal);
        if (!current()) return;
        adopt(latest);
        return;
      }
      this.requireFullReport = false;
      if (records === previous.records && previous.phase === "idle") return;
      store.setInvocations({ phase: "idle", records, moveCount: snapshot.moves.length });
    } catch (error) {
      if (error instanceof RequestRateLimitFailure) {
        nextPollMs = Math.max(nextPollMs, error.retryAfterSeconds * 1000);
      }
      if (current() && !accessLost(error)) {
        if (error instanceof ApiFailure && error.kind === "malformed") {
          this.requireFullReport = true;
        }
        store.setInvocations({ ...store.getInvocations(), phase: "error" });
      }
    } finally {
      if (current()) {
        this.request = null;
        const state = store.getInvocations();
        if (state.phase === "loading") store.setInvocations({ ...state, phase: "idle" });
        // Attempts can finish without a chess revision; reads never authorize another turn.
        if (!isTerminal(snapshot)) {
          this.timer = setTimeout(() => {
            void this.load("background");
          }, nextPollMs);
        }
      }
    }
  }
}
