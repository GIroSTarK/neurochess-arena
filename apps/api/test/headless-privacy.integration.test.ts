import { randomUUID } from "node:crypto";

import { gameInvocationsSchema } from "@neurochess/contracts";
import { providerCredentials } from "@neurochess/database";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLoggerOptions } from "../src/logger.js";

import { aiMatch, control, gatedAdapter, output, turnCommand } from "./ai-turn-helpers.js";
import { analysisSample } from "./analysis-helpers.js";
import { ClientHarness, startGame } from "./headless-client.js";
import { gameRecords } from "./history-deletion-helpers.js";
import { createScriptedAdapter } from "./providers/scripted-adapter.js";
import { turnCatalog, withTurnCatalog } from "./providers/turn-catalog.js";

const harness = new ClientHarness();
afterEach(async () => {
  vi.unstubAllGlobals();
  await harness.dispose();
});

describe("headless identity and credential boundaries", () => {
  it("blocks stale discovery, turns and revocation when a saved ID is reused", async () => {
    const adapter = createScriptedAdapter({
      provider: "openai",
      models: [{ ok: true, models: turnCatalog("openai") }],
      moves: [output("e2e4")],
    });
    const api = await harness.start({ aiAdapters: { openai: adapter } });
    const account = await harness.account(api);
    const { client } = await harness.client(api, account);
    const { client: other } = await harness.client(api, await account.anotherSession());
    const input = {
      credentialId: randomUUID(),
      provider: "openai",
      save: true,
      label: "Test",
      apiKey: "first-1234",
    } as const;
    const { credentialId, credentialGeneration } = await client.credentials.save(input);
    const selected = { credentialId, credentialGeneration };
    const { snapshot, controllerId } = await startGame(client, aiMatch);
    await other.credentials.revoke(selected);
    const replacement = await other.credentials.save({ ...input, apiKey: "second-1234" });
    expect(replacement.credentialGeneration).not.toBe(credentialGeneration);
    await client.credentials.revoke(selected);
    expect((await client.credentials.list()).credentials).toEqual([replacement]);
    expect(await client.providers.discover({ ...selected, provider: "openai" })).toEqual({
      ok: false,
      error: { code: "provider_auth" },
    });
    const paused = await client.games.turn(turnCommand(snapshot, controllerId), selected);
    expect(paused).toMatchObject({ state: "paused", moves: [] });
    expect(await client.games.invocations(snapshot.gameId)).toMatchObject({
      pauseReason: "provider_error",
      turns: [{ invalidOutputCount: 0, attempts: [{ error: { code: "provider_auth" } }] }],
    });
    expect(adapter.discoveryCalls).toBe(0);
    expect(adapter.moveCalls).toBe(0);
    const step = await client.games.turn(
      { ...turnCommand(paused, controllerId), step: true },
      { credentialId, credentialGeneration: replacement.credentialGeneration },
    );
    expect(step).toMatchObject({ state: "paused", moves: [{ uci: "e2e4" }] });
  });

  it("isolates account history, analysis, invocation data and credentials, including guest admission", async () => {
    const adapter = createScriptedAdapter({
      provider: "openai",
      models: [{ ok: true, models: turnCatalog("openai") }],
      moves: [output("e2e4")],
    });
    const api = await harness.start({ aiAdapters: { openai: adapter } });
    const owner = await harness.client(api, await harness.account(api));
    const { client: other } = await harness.client(api, await harness.account(api));
    const guest = await harness.client(api);
    const { credentialId, credentialGeneration } = await owner.client.credentials.save({
      provider: "openai",
      credentialId: randomUUID(),
      save: true,
      label: "Saved",
      apiKey: "saved-fixture-1234",
    });
    const { snapshot, controllerId } = await startGame(owner.client, aiMatch);
    const { gameId } = snapshot;
    const moved = await owner.client.games.turn(turnCommand(snapshot, controllerId), {
      credentialId,
      credentialGeneration,
    });
    expect(moved.moves).toMatchObject([{ uci: "e2e4" }]);
    const stopped = await owner.client.games.lifecycle(control(moved, "abort"));
    const analysis = await owner.client.analysis.write(gameId, [analysisSample(stopped, 1)]);
    expect((await owner.client.analysis.read(gameId)).samples).toEqual(analysis.samples);
    expect((await owner.client.history.list({ limit: 20 })).games).toMatchObject([{ gameId }]);

    for (const read of [
      other.games.getSnapshot,
      other.games.getDetails,
      other.games.invocations,
      other.games.replay,
      other.games.pgn,
      (id: string) => other.analysis.read(id),
      guest.client.games.getDetails,
    ]) {
      await expect(read(gameId)).rejects.toMatchObject({
        kind: "api",
        status: 404,
        code: "NOT_FOUND",
      });
    }

    expect((await other.history.list({ limit: 20 })).games).toEqual([]);
    expect((await other.credentials.list()).credentials).toEqual([]);
    const source = { provider: "openai", credentialId, credentialGeneration } as const;
    expect(await other.providers.discover(source)).toEqual({
      ok: false,
      error: { code: "provider_auth" },
    });
    await expect(guest.client.providers.discover(source)).rejects.toMatchObject({
      kind: "local",
      code: "UNAUTHORIZED",
    });
    await expect(guest.client.credentials.list()).rejects.toMatchObject({
      kind: "local",
      code: "CREDENTIAL_UNAUTHORIZED",
    });
    await expect(
      guest.client.rooms.create({ operationId: randomUUID(), ownerColor: "white" }),
    ).rejects.toMatchObject({ kind: "local", code: "UNAUTHORIZED" });
    const { cookie } = guest.session;
    expect((await harness.get(api, cookie, "/credentials")).statusCode).toBe(401);
    expect((await harness.post(api, cookie, "/providers/models", source)).json()).toEqual({
      ok: false,
      error: { code: "provider_auth" },
    });
    expect((await harness.post(api, cookie, "/rooms/creation-operation", {})).statusCode).toBe(401);
    expect(
      (
        await harness.post(api, cookie, "/rooms", {
          operationId: randomUUID(),
          ownerColor: "white",
        })
      ).statusCode,
    ).toBe(401);
    expect(adapter.discoveryCalls).toBe(1);
    expect(adapter.moveCalls).toBe(1);
  });

  it("keeps session keys out of persistence, logs and the raw and parsed reports", async () => {
    const apiKey = `fixture-${randomUUID()}`;
    let logged = false;
    let logLines = 0;
    const adapter = createScriptedAdapter({
      provider: "openai",
      models: Array.from({ length: 2 }, () => ({
        ok: true as const,
        models: turnCatalog("openai"),
      })),
      moves: [
        ({ apiKey: received, requestTimer }) => {
          requestTimer?.start();

          return output("e2e4", "echo " + received);
        },
      ],
    });
    const api = await harness.start({
      aiAdapters: { openai: adapter },
      logger: {
        ...createLoggerOptions("info"),
        stream: {
          write: (chunk: string) => {
            logLines++;
            logged ||= chunk.includes(apiKey);
          },
        },
      },
    });
    const owner = await harness.account(api);
    const writes = vi.fn();
    vi.stubGlobal("localStorage", { setItem: writes });
    vi.stubGlobal("sessionStorage", { setItem: writes });
    vi.stubGlobal("indexedDB", { open: writes });
    const { client } = await harness.client(api, owner);
    const discovery = await client.providers.discover({ provider: "openai", apiKey });
    expect(discovery.ok).toBe(true);
    const { snapshot, controllerId } = await startGame(client, aiMatch);
    const { gameId } = snapshot;
    const accepted = await client.games.turn(turnCommand(snapshot, controllerId), { apiKey });
    expect(accepted.moves).toHaveLength(1);
    const report = await client.games.invocations(gameId);
    const response = await harness.get(api, owner.cookie, `/games/${gameId}/invocations`);
    expect(response.statusCode).toBe(200);
    const raw: unknown = response.json();
    expect(gameInvocationsSchema.parse(raw)).toStrictEqual(raw);
    expect(report).toStrictEqual(raw);
    const attempt = report.turns[0]!.attempts[0]!;
    expect(attempt.timing?.inferenceMs).toBeGreaterThanOrEqual(0);
    expect(attempt).toMatchObject({ outcome: "accepted", commentary: null });
    const records = await gameRecords(api, gameId);
    expect(JSON.stringify([records, discovery, report, raw, accepted]).includes(apiKey)).toBe(
      false,
    );
    expect(
      await api.database.db.$count(
        providerCredentials,
        eq(providerCredentials.userId, owner.principal.userId),
      ),
    ).toBe(0);
    expect(logLines).toBeGreaterThan(0);
    expect(logged).toBe(false);
    expect(writes).not.toHaveBeenCalled();
    expect(adapter.moveCalls).toBe(1);
  });

  it("withholds a delayed private result and retires concurrent work after an account switch", async () => {
    const api = await harness.start();
    const original = await harness.account(api);
    const replacement = await harness.account(api);
    const { client, session, lifetime, responses } = await harness.client(api, {
      cookie: original.cookie,
    });
    const { snapshot } = await client.games.create(aiMatch);
    const privateGames = new Set([snapshot.gameId]);
    lifetime.signal.addEventListener("abort", () => privateGames.clear(), { once: true });
    const arrived = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    responses.intercept = async (path, response) => {
      if (path === "/credentials" && response.ok) {
        arrived.resolve();
        await release.promise;
      }

      if (path.endsWith("/details") && response.ok) session.cookie = replacement.cookie;
    };
    const pending = client.credentials.list();

    try {
      await Promise.race([arrived.promise, pending]);
      await expect(client.games.getDetails(snapshot.gameId)).rejects.toMatchObject({
        kind: "cancelled",
      });
      expect(lifetime.signal.aborted).toBe(true);
      expect(privateGames.size).toBe(0);
    } finally {
      release.resolve();
    }

    await expect(pending).rejects.toMatchObject({ kind: "cancelled" });
    await expect(client.games.unfinished()).rejects.toMatchObject({ kind: "cancelled" });
    const fresh = await harness.client(api, session);
    expect(await fresh.client.games.unfinished()).toBeNull();
  });

  it.each(["e2e4", "e2e5"])(
    "cannot restore a deleted account's game or retry a delayed %s",
    async (uci) => {
      const gate = gatedAdapter();
      const api = await harness.start({ aiAdapters: { openai: withTurnCatalog(gate.adapter) } });
      const account = await harness.account(api);
      const { client } = await harness.client(api, account);
      const settings = await harness.client(api, await account.anotherSession());
      const { snapshot, controllerId } = await startGame(client, aiMatch);
      const pending = client.games.turn(turnCommand(snapshot, controllerId), {
        apiKey: "fixture-only",
      });
      await Promise.race([gate.entered, pending]);
      const before = await gameRecords(api, snapshot.gameId);

      try {
        expect(before.invocations).toMatchObject([{ outcome: "in_flight" }]);
        await settings.client.auth.deleteAccount();
      } finally {
        gate.resolve(output(uci));
      }

      await expect(pending).rejects.toMatchObject({ kind: "api", status: 401 });
      const after = await gameRecords(
        api,
        snapshot.gameId,
        before.turns.map((t) => t.id),
      );
      expect(Object.values(after).every((rows) => rows.length === 0)).toBe(true);
      expect(gate.adapter.moveCalls).toBe(1);
    },
  );
});
