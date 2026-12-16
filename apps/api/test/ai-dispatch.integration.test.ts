import { randomUUID } from "node:crypto";

import {
  aiControllers,
  aiTurnReservations,
  gameCommands,
  gameParticipants,
  type GameRepository,
  games,
  moves,
} from "@neurochess/database";
import { and, eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";

import { createGameService } from "../src/games/service.js";

import { access, control, createControlledAiGame, turnCommand } from "./ai-turn-helpers.js";
import { ApiHarness } from "./helpers.js";
import { anthropicFixture as fixture } from "./providers/anthropic-fixtures.js";
import { type HttpStep, mockHttp } from "./providers/mock-http.js";

const harness = new ApiHarness();
afterEach(() => harness.dispose());

async function paginatedTurn(steps: HttpStep[]) {
  const api = await harness.createApi();
  const { principal } = await harness.guest(api);
  const http = mockHttp(steps);
  const readsAfterRequests: number[] = [];
  const repository: GameRepository = {
    ...api.repository,
    write: (action) =>
      api.repository.write((tx) =>
        action({
          ...tx,
          getMoves(id) {
            readsAfterRequests.push(http.requests.length);
            return tx.getMoves(id);
          },
        }),
      ),
  };
  const service = createGameService(repository, {
    nodeEnv: "test",
    sandboxEnabled: false,
    aiAdapters: { anthropic: fixture.createAdapter(http.transport) },
  });
  const seat = {
    type: "ai" as const,
    provider: fixture.provider,
    modelId: fixture.modelId,
    parameters: fixture.parameters,
  };
  const { details, controllerId } = await createControlledAiGame(
    service,
    principal,
    { mode: "ai_vs_ai", seats: { white: seat, black: seat } },
    randomUUID(),
  );
  readsAfterRequests.length = 0;
  return {
    api,
    service,
    principal,
    controllerId,
    snapshot: details.snapshot,
    http,
    readsAfterRequests,
  };
}

it.each([false, true])(
  "restores only for reservation and outcomes across pages (retry: %s)",
  async (retry) => {
    const { service, principal, controllerId, snapshot, http, readsAfterRequests } =
      await paginatedTurn([
        ...fixture.catalog([fixture.modelId, "future-text-model"]),
        ...(retry ? [fixture.completion('{"move":"e2e5"}')] : []),
        fixture.completion('{"move":"e2e4"}'),
      ]);
    const result = await service.aiTurn(principal, turnCommand(snapshot, controllerId), access());
    expect(result).toMatchObject({ version: 1, moves: [{ uci: "e2e4" }] });
    expect(http.requests.map(({ method }) => method)).toEqual(
      retry ? ["GET", "GET", "POST", "POST"] : ["GET", "GET", "POST"],
    );
    expect(readsAfterRequests).toEqual(retry ? [0, 3, 4] : [0, 3]);
  },
);

it("rejects a move-only history inconsistency when restoring an in-flight outcome", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { api, service, principal, controllerId, snapshot, http } = await paginatedTurn([
    ...fixture.catalog([fixture.modelId]),
    fixture.completion('{"move":"e2e4"}'),
    ...fixture.catalog([fixture.modelId]),
    async () => {
      entered.resolve();
      await release.promise;
      return fixture.completion('{"move":"e7e5"}');
    },
  ]);
  const first = await service.aiTurn(principal, turnCommand(snapshot, controllerId), access());
  const pending = service.aiTurn(principal, turnCommand(first, controllerId), access());
  const { db } = api.database;
  const { gameId } = snapshot;
  await entered.promise;
  try {
    await db.update(moves).set({ san: "e3" }).where(eq(moves.gameId, gameId));
  } finally {
    release.resolve();
  }
  await expect(pending).rejects.toMatchObject({ code: "GAME_INTEGRITY" });
  expect(http.requests).toHaveLength(4);
  expect(await db.$count(moves, eq(moves.gameId, gameId))).toBe(1);
  expect(await db.$count(gameCommands, eq(gameCommands.gameId, gameId))).toBe(1);
  expect(await api.repository.read((reader) => reader.getGame(gameId))).toMatchObject({
    version: first.version,
    fen: first.fen,
    pgn: first.pgn,
  });
});

it.each([
  ["pause", "GAME_CONFLICT"],
  ["owner", "NOT_FOUND"],
  ["seat", "GAME_CONFLICT"],
  ["configuration", "GAME_CONFLICT"],
  ["position", "GAME_INTEGRITY"],
  ["lease", "AI_CONTROLLER_LOST"],
  ["reservation", "GAME_CONFLICT"],
] as const)("stops before another catalog page after a change to %s", async (change, code) => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const pages = fixture.catalog([fixture.modelId, "future-text-model"]);
  const { api, service, principal, controllerId, snapshot, http } = await paginatedTurn([
    async () => {
      entered.resolve();
      await release.promise;
      return pages[0] as Response;
    },
    ...pages.slice(1),
    fixture.completion('{"move":"e2e4"}'),
  ]);
  const { db } = api.database;
  const { gameId } = snapshot;
  const pending = service.aiTurn(principal, turnCommand(snapshot, controllerId), access());
  await entered.promise;
  let currentSnapshot = snapshot;
  try {
    if (change === "pause") {
      currentSnapshot = await service.lifecycle(
        principal,
        control(snapshot, "pause", controllerId),
      );
    } else if (change === "owner") {
      const other = await harness.guest(api);
      await db.update(games).set({ ownerGuestSessionId: other.id }).where(eq(games.id, gameId));
    } else if (change === "seat" || change === "configuration") {
      await db
        .update(gameParticipants)
        .set(change === "seat" ? { id: randomUUID() } : { parameters: { maxOutputTokens: 64 } })
        .where(
          and(
            eq(gameParticipants.gameId, gameId),
            eq(gameParticipants.color, change === "seat" ? "white" : "black"),
          ),
        );
    } else if (change === "position") {
      await db.update(games).set({ pgn: "corrupt" }).where(eq(games.id, gameId));
    } else if (change === "lease") {
      await db
        .update(aiControllers)
        .set({ controllerId: randomUUID() })
        .where(eq(aiControllers.gameId, gameId));
    } else {
      await db
        .update(aiTurnReservations)
        .set({ reservationId: randomUUID() })
        .where(eq(aiTurnReservations.gameId, gameId));
    }
  } finally {
    release.resolve();
  }
  await expect(pending).rejects.toMatchObject(
    code === "GAME_CONFLICT" ? { code, currentSnapshot } : { code },
  );
  expect(http.requests).toHaveLength(1);
  expect(await api.repository.read((reader) => reader.getModelInvocations(gameId))).toEqual([]);
});
