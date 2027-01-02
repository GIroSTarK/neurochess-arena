import { randomUUID } from "node:crypto";

import {
  type AiProvider,
  credentialMetadataSchema,
  gameInvocationsSchema,
  gameSnapshotSchema,
  operationsSnapshotSchema,
  type SavedCredentialReference,
} from "@neurochess/contracts";
import { guestSessions, providerCredentials } from "@neurochess/database";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildApp } from "../src/app.js";
import { createAccountAuth } from "../src/auth/service.js";
import { createCredentialCipher } from "../src/credentials/crypto.js";
import { createGuestService } from "../src/guests/service.js";
import { createLoggerOptions } from "../src/logger.js";
import { createOperations } from "../src/monitoring/operations.js";
import { createProviderModelService } from "../src/providers/model-service.js";

import { AccountGameHarness, authEnvironment, type TestSession } from "./account-game-helpers.js";
import { control, turnCommand } from "./ai-turn-helpers.js";
import { type TestApi, WEB_ORIGIN } from "./helpers.js";
import { type AdapterContractFixture, PROVIDER_KEY } from "./providers/adapter-contract.js";
import { anthropicFixture } from "./providers/anthropic-fixtures.js";
import { googleFixture } from "./providers/google-fixtures.js";
import { mockHttp } from "./providers/mock-http.js";
import { openAiFixture } from "./providers/openai-fixtures.js";
import { openRouterFixture } from "./providers/openrouter-fixtures.js";

const fixtures = [openAiFixture, anthropicFixture, googleFixture, openRouterFixture];
const harness = new AccountGameHarness();
afterEach(() => harness.dispose());

async function save(
  api: TestApi,
  account: TestSession,
  provider: AiProvider,
  changes: object = {},
) {
  const response = await harness.postAsAccount(api, account, "/credentials", {
    credentialId: randomUUID(),
    provider,
    apiKey: PROVIDER_KEY,
    label: "Test",
    save: true,
    ...changes,
  });
  expect(response.statusCode, response.body).toBe(201);
  const { credentialId, credentialGeneration } = credentialMetadataSchema.parse(response.json());

  return { credentialId, credentialGeneration };
}

async function createControlledGame(
  api: TestApi,
  cookie: string,
  fixture: AdapterContractFixture = openAiFixture,
) {
  const seat = {
    type: "ai",
    provider: fixture.provider,
    modelId: fixture.modelId,
    parameters: fixture.parameters,
  };
  const { snapshot } = await harness.createGame(api, cookie, {
    mode: "ai_vs_ai",
    seats: { white: seat, black: seat },
  });
  const claim = await harness.post(api, cookie, `/games/${snapshot.gameId}/controller`, {
    gameId: snapshot.gameId,
    controllerId: snapshot.gameId,
    expectedVersion: snapshot.version,
    action: "acquire",
  });
  expect(claim.statusCode).toBe(200);

  return snapshot;
}

async function invocations(api: TestApi, cookie: string, gameId: string) {
  const response = await api.app.inject({
    url: `/games/${gameId}/invocations`,
    headers: { cookie },
  });
  expect(response.statusCode).toBe(200);

  return gameInvocationsSchema.parse(response.json());
}

describe("saved credentials in authorized provider operations", () => {
  it.each([
    { failure: "guest expiry", status: 401, code: "UNAUTHORIZED" },
    { failure: "session-key sign-out", status: 401, code: "UNAUTHORIZED" },
    { failure: "saved-key sign-out", status: 401, code: "UNAUTHORIZED" },
    { failure: "database error", status: 500, code: "INTERNAL_SERVER_ERROR" },
  ])(
    "keeps $failure before inference dispatch out of provider telemetry",
    async ({ failure, status, code }) => {
      const http = mockHttp(openAiFixture.catalog([openAiFixture.modelId]));
      const adapter = openAiFixture.createAdapter(http.transport);
      const api = await harness.createAuthenticatedApi({ aiAdapters: { openai: adapter } });
      const owner =
        failure === "guest expiry" ? await harness.guest(api) : await harness.account(api);
      const credential =
        failure === "saved-key sign-out"
          ? await save(api, owner, "openai")
          : { apiKey: PROVIDER_KEY };
      const snapshot = await createControlledGame(api, owner.cookie);
      const requestMove = adapter.requestMove.bind(adapter);
      const inference = vi.spyOn(adapter, "requestMove").mockImplementationOnce(async (input) => {
        if (failure === "database error") {
          vi.spyOn(api.repository, "write").mockRejectedValueOnce(
            new Error("Database unavailable"),
          );
        } else if (owner.principal.kind === "guest") {
          await api.database.db
            .update(guestSessions)
            .set({
              lastSeenAt: sql`clock_timestamp() - interval '2 hours'`,
              expiresAt: sql`clock_timestamp() - interval '1 hour'`,
            })
            .where(eq(guestSessions.id, owner.principal.guestSessionId));
        } else {
          await harness.post(api, owner.cookie, "/api/auth/sign-out", {});
        }

        return requestMove(input);
      });
      const result = await harness.post(api, owner.cookie, `/games/${snapshot.gameId}/ai-turn`, {
        ...turnCommand(snapshot, snapshot.gameId),
        ...credential,
      });
      expect(result.statusCode).toBe(status);
      expect(result.json()).toMatchObject({ code });
      expect(result.body).not.toContain("Database unavailable");
      expect(http.requests.map((request) => request.method)).toEqual(["GET"]);
      expect(inference.mock.calls[0]?.[0].apiKey.length).toBe(0);
      expect(await api.repository.read((reader) => reader.getGame(snapshot.gameId))).toMatchObject({
        state: "active",
        version: 0,
      });
      const attempts = await api.repository.read((reader) =>
        reader.getModelInvocations(snapshot.gameId),
      );
      expect(attempts).toMatchObject([{ errorCode: null, errorReason: null, durationMs: null }]);
      const telemetry = await api.app.inject("/internal/operations");
      expect(operationsSnapshotSchema.parse(telemetry.json()).counters).toMatchObject({
        providerCalls: 1,
        providerUnavailable: 0,
      });
    },
  );

  it("clears discovery access after a failed dispatch check without counting a provider call", async () => {
    const http = mockHttp([]);
    const adapter = openAiFixture.createAdapter(http.transport);
    const api = await harness.createAuthenticatedApi({ aiAdapters: { openai: adapter } });
    const guest = await harness.guest(api);
    const listModels = adapter.listModels.bind(adapter);
    const discovery = vi.spyOn(adapter, "listModels").mockImplementationOnce((input) => {
      vi.spyOn(api.repository, "write").mockRejectedValueOnce(new Error("Database unavailable"));

      return listModels(input);
    });
    const result = await harness.post(api, guest.cookie, "/providers/models", {
      provider: "openai",
      apiKey: PROVIDER_KEY,
    });
    expect(result.statusCode).toBe(500);
    expect(result.json()).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(http.requests).toHaveLength(0);
    expect(discovery.mock.calls[0]?.[0].apiKey.length).toBe(0);
    const telemetry = await api.app.inject("/internal/operations");
    expect(operationsSnapshotSchema.parse(telemetry.json()).counters).toMatchObject({
      providerCalls: 0,
      providerUnavailable: 0,
    });
  });

  it("rejects standalone discovery delivery after its exact account session is revoked", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const catalog = () => openAiFixture.catalog([openAiFixture.modelId])[0] as Response;
    const http = mockHttp([
      async () => {
        entered.resolve();
        await release.promise;

        return catalog();
      },
      catalog(),
    ]);
    const api = await harness.createAuthenticatedApi();
    const account = await harness.account(api);
    const otherSession = await account.anotherSession();
    const operations = createOperations();
    const standalone = await buildApp({
      operations,
      readiness: api.database,
      webOrigin: WEB_ORIGIN,
      auth: createAccountAuth(api.database, authEnvironment),
      providerApi: {
        models: createProviderModelService(api.repository, {
          operations,
          aiAdapters: { openai: openAiFixture.createAdapter(http.transport) },
        }),
        guests: createGuestService(api.repository, 3600),
      },
    });
    const discover = (cookie: string) =>
      standalone
        .inject({
          method: "POST",
          url: "/providers/models",
          headers: { origin: WEB_ORIGIN, cookie, "x-neurochess-identity": "account" },
          payload: { provider: "openai", apiKey: PROVIDER_KEY },
        })
        .then((response) => response);

    try {
      const pending = discover(account.cookie);

      try {
        await entered.promise;
        expect((await harness.post(api, account.cookie, "/api/auth/sign-out", {})).statusCode).toBe(
          200,
        );
        expect(
          await api.repository.read((reader) =>
            reader.hasAccountSession(account.principal.userId, account.principal.sessionId),
          ),
        ).toBe(false);
        expect(
          await api.repository.read((reader) =>
            reader.hasAccountSession(
              otherSession.principal.userId,
              otherSession.principal.sessionId,
            ),
          ),
        ).toBe(true);
      } finally {
        release.resolve();
      }

      const rejected = await pending;
      expect(rejected.statusCode).toBe(401);
      expect(rejected.json()).toMatchObject({ code: "UNAUTHORIZED" });
      expect(rejected.headers["cache-control"]).toBe("no-store");
      expect(rejected.body).not.toContain(PROVIDER_KEY);
      expect(rejected.body).not.toContain(openAiFixture.modelId);
      const accepted = await discover(otherSession.cookie);
      expect(accepted.statusCode).toBe(200);
      expect(accepted.json()).toMatchObject({ ok: true, models: [{ id: openAiFixture.modelId }] });
      expect((await standalone.inject({ url: "/games/unfinished" })).statusCode).toBe(404);
    } finally {
      release.resolve();
      await standalone.close();
    }
  });

  it.each(["discovery", "turn"] as const)(
    "fences a saved-key %s outcome after session revocation",
    async (operation) => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const catalog = openAiFixture.catalog([openAiFixture.modelId])[0] as Response;
      const gated = async () => {
        entered.resolve();
        await release.promise;

        return operation === "discovery"
          ? catalog
          : openAiFixture.completion(JSON.stringify({ move: "e2e4" }));
      };
      const http = mockHttp(operation === "discovery" ? [gated] : [catalog, gated]);
      const api = await harness.createAuthenticatedApi({
        aiAdapters: { openai: openAiFixture.createAdapter(http.transport) },
      });
      const account = await harness.account(api);
      const reference = await save(api, account, "openai");
      const snapshot = await createControlledGame(api, account.cookie);
      const pending = harness.post(
        api,
        account.cookie,
        operation === "discovery" ? "/providers/models" : `/games/${snapshot.gameId}/ai-turn`,
        operation === "discovery"
          ? { provider: "openai", ...reference }
          : { ...turnCommand(snapshot, snapshot.gameId), ...reference },
      );
      await entered.promise;

      try {
        expect((await harness.post(api, account.cookie, "/api/auth/sign-out", {})).statusCode).toBe(
          200,
        );
      } finally {
        release.resolve();
      }

      expect((await pending).statusCode).toBe(401);
      const stored = await api.repository.read((reader) => reader.getMoves(snapshot.gameId));
      expect(stored).toHaveLength(0);
    },
  );
  it.each(fixtures)(
    "uses $provider through discovery, invalid retry and legal acceptance without exposing the saved key",
    async (fixture) => {
      const logs: string[] = [];
      const http = mockHttp([
        ...fixture.catalog([fixture.modelId]),
        ...fixture.catalog([fixture.modelId]),
        fixture.completion(JSON.stringify({ move: "e2e5" })),
        fixture.completion(
          JSON.stringify({ move: "e2e4", commentary: PROVIDER_KEY }),
          fixture.reportedUsage,
        ),
      ]);
      const api = await harness.createAuthenticatedApi({
        aiAdapters: { [fixture.provider]: fixture.createAdapter(http.transport) },
        logger: {
          ...createLoggerOptions("info"),
          stream: { write: (line: string) => logs.push(line) },
        },
      });
      const account = await harness.account(api);
      const reference = await save(api, account, fixture.provider);
      const discovery = await harness.post(api, account.cookie, "/providers/models", {
        provider: fixture.provider,
        ...reference,
      });
      expect(discovery.statusCode, discovery.body).toBe(200);
      expect(discovery.json()).toMatchObject({ ok: true, models: [{ id: fixture.modelId }] });
      const snapshot = await createControlledGame(api, account.cookie, fixture);
      const body = { ...turnCommand(snapshot, snapshot.gameId), ...reference };
      const result = await harness.post(
        api,
        account.cookie,
        `/games/${snapshot.gameId}/ai-turn`,
        body,
      );
      expect(result.statusCode, result.body).toBe(200);
      expect(gameSnapshotSchema.parse(result.json())).toMatchObject({
        state: "active",
        moves: [{ uci: "e2e4" }],
      });
      const records = await invocations(api, account.cookie, snapshot.gameId);
      expect(records.turns[0]).toMatchObject({
        invalidOutputCount: 1,
        attempts: [
          { outcome: "model_invalid", error: { code: "model_invalid" } },
          { outcome: "accepted", commentary: null, usage: fixture.reportedUsage },
        ],
      });
      const count = http.requests.length;
      expect(count).toBe(fixture.catalog([fixture.modelId]).length * 2 + 2);
      expect(
        http.requests.every((request) =>
          [PROVIDER_KEY, `Bearer ${PROVIDER_KEY}`].includes(fixture.credential(request) ?? ""),
        ),
      ).toBe(true);
      const duplicate = await harness.post(
        api,
        account.cookie,
        `/games/${snapshot.gameId}/ai-turn`,
        body,
      );
      expect(duplicate.statusCode).toBe(409);
      expect(http.requests).toHaveLength(count);
      const persisted = await api.repository.read(async (reader) => ({
        game: await reader.getGame(snapshot.gameId),
        seats: await reader.getParticipants(snapshot.gameId),
        moves: await reader.getMoves(snapshot.gameId),
        attempts: await reader.getModelInvocations(snapshot.gameId),
      }));
      expect(
        JSON.stringify({
          persisted,
          records,
          response: result.json<unknown>(),
          discovery: discovery.json<unknown>(),
          logs,
        }),
      ).not.toContain(PROVIDER_KEY);
      expect(JSON.stringify(persisted)).not.toContain(reference.credentialId);
      expect(JSON.stringify(persisted)).not.toContain(reference.credentialGeneration);
    },
  );

  it.each(["missing", "foreign", "provider", "tampered", "key-id"] as const)(
    "pauses safely for a %s credential and preserves the retry budget",
    async (kind) => {
      const http = mockHttp([]);
      const api = await harness.createAuthenticatedApi({
        aiAdapters: { openai: openAiFixture.createAdapter(http.transport) },
      });
      const account = await harness.account(api);
      const other = kind === "foreign" ? await harness.account(api) : account;
      const reference =
        kind === "missing"
          ? { credentialId: randomUUID(), credentialGeneration: randomUUID() }
          : await save(api, other, kind === "provider" ? "google" : "openai");

      if (kind === "tampered" || kind === "key-id") {
        await api.database.db
          .update(providerCredentials)
          .set(kind === "tampered" ? { authTag: "00".repeat(16) } : { keyId: "lost-key" })
          .where(
            and(
              eq(providerCredentials.userId, account.principal.userId),
              eq(providerCredentials.id, reference.credentialId),
            ),
          );
      }

      const discovery = await harness.post(api, account.cookie, "/providers/models", {
        provider: "openai",
        ...reference,
      });
      expect(discovery.json()).toEqual({ ok: false, error: { code: "provider_auth" } });
      const snapshot = await createControlledGame(api, account.cookie);
      const result = await harness.post(api, account.cookie, `/games/${snapshot.gameId}/ai-turn`, {
        ...turnCommand(snapshot, snapshot.gameId),
        ...reference,
      });
      expect(result.statusCode, result.body).toBe(200);
      expect(gameSnapshotSchema.parse(result.json())).toMatchObject({
        state: "paused",
        result: "*",
        moves: [],
      });
      expect((await invocations(api, account.cookie, snapshot.gameId)).turns[0]).toMatchObject({
        invalidOutputCount: 0,
        attempts: [{ outcome: "provider_error", error: { code: "provider_auth" }, usage: null }],
      });
      expect(http.requests).toHaveLength(0);
    },
  );

  it.each(["lease", "credential"] as const)(
    "blocks another turn catalog page when the %s changes before dispatch",
    async (change) => {
      const pages = anthropicFixture.catalog([anthropicFixture.modelId, "future-text-model"]);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const http = mockHttp([
        async () => {
          entered.resolve();
          await release.promise;

          return pages[0] as Response;
        },
        ...pages.slice(1),
      ]);
      let expireDuringLookup: string | undefined;
      const api = await harness.createAuthenticatedApi({
        aiAdapters: { anthropic: anthropicFixture.createAdapter(http.transport) },
        repository: (repository) => ({
          ...repository,
          write: (action) =>
            repository.write((tx) =>
              action({
                ...tx,
                async getProviderCredential(...args) {
                  const record = await tx.getProviderCredential(...args);

                  if (expireDuringLookup) {
                    await tx.setAiController(expireDuringLookup, expireDuringLookup, 0);
                  }

                  return record;
                },
              }),
            ),
        }),
      });
      const account = await harness.account(api);
      const reference = await save(api, account, "anthropic");
      const snapshot = await createControlledGame(api, account.cookie, anthropicFixture);
      const pending = harness.post(api, account.cookie, `/games/${snapshot.gameId}/ai-turn`, {
        ...turnCommand(snapshot, snapshot.gameId),
        ...reference,
      });
      await entered.promise;

      try {
        if (change === "lease") {
          expireDuringLookup = snapshot.gameId;
        } else {
          const revoked = await harness.postAsAccount(
            api,
            account,
            "/credentials/revoke",
            reference,
          );
          expect(revoked.statusCode).toBe(200);
          await save(api, account, "anthropic", { credentialId: reference.credentialId });
        }
      } finally {
        release.resolve();
      }

      const result = await pending;
      expect(http.requests).toHaveLength(1);

      if (change === "lease") {
        expect(result.statusCode).toBe(409);
        expect(result.json()).toMatchObject({ code: "AI_CONTROLLER_LOST" });
      } else {
        expect(result.json()).toMatchObject({ state: "paused", moves: [] });
        expect((await invocations(api, account.cookie, snapshot.gameId)).turns[0]).toMatchObject({
          attempts: [{ outcome: "provider_error", error: { code: "provider_auth" } }],
        });
      }
    },
  );

  it.each(["missing", "saved"] as const)(
    "does not adopt a late save between reservation and the first catalog request (initially %s)",
    async (initial) => {
      const reserved = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const http = mockHttp(openAiFixture.catalog([openAiFixture.modelId]));
      const api = await harness.createAuthenticatedApi({
        aiAdapters: { openai: openAiFixture.createAdapter(http.transport) },
        repository: (repository) => ({
          ...repository,
          async write(action) {
            const written = { reservation: false };
            const result = await repository.write((tx) =>
              action({
                ...tx,
                async reserveAiTurn(reservation) {
                  await tx.reserveAiTurn(reservation);
                  written.reservation = true;
                },
              }),
            );

            if (written.reservation) {
              reserved.resolve();
              await release.promise;
            }

            return result;
          },
        }),
      });
      const otherApi = await harness.createAuthenticatedApi();
      const account = await harness.account(api);
      const reference =
        initial === "missing"
          ? { credentialId: randomUUID(), credentialGeneration: randomUUID() }
          : await save(api, account, "openai");
      const snapshot = await createControlledGame(api, account.cookie);
      const pending = harness.post(api, account.cookie, `/games/${snapshot.gameId}/ai-turn`, {
        ...turnCommand(snapshot, snapshot.gameId),
        ...reference,
      });
      await reserved.promise;

      try {
        if (initial === "saved") {
          const cleared = await harness.postAsAccount(otherApi, account, "/credentials/clear", {
            confirm: true,
          });
          expect(cleared.statusCode).toBe(200);
        }

        await save(otherApi, account, "openai", { credentialId: reference.credentialId });
      } finally {
        release.resolve();
      }

      expect((await pending).json()).toMatchObject({ state: "paused", moves: [] });
      expect(http.requests).toHaveLength(0);
      expect((await invocations(api, account.cookie, snapshot.gameId)).turns[0]).toMatchObject({
        invalidOutputCount: 0,
        attempts: [{ outcome: "provider_error", error: { code: "provider_auth" }, usage: null }],
      });
    },
  );

  it.each([
    { stage: "discovery", replacement: "none" },
    { stage: "invalid", replacement: "none" },
    { stage: "valid", replacement: "none" },
    { stage: "discovery", replacement: "late save" },
    { stage: "invalid", replacement: "different key" },
    { stage: "valid", replacement: "different key" },
  ] as const)(
    "rechecks revocation after $stage while allowing dispatched results (replacement: $replacement)",
    async ({ stage, replacement }) => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const fixture = openAiFixture;
      const catalog = fixture.catalog([fixture.modelId])[0]!;
      const gated = async () => {
        entered.resolve();
        await release.promise;
        if (stage === "discovery") return catalog as Response;

        return fixture.completion(JSON.stringify({ move: stage === "invalid" ? "e2e5" : "e2e4" }));
      };
      const http = mockHttp([
        ...(stage === "discovery" ? [gated] : [catalog, gated]),
        ...fixture.catalog([fixture.modelId]),
        fixture.completion(JSON.stringify({ move: "e2e4" })),
      ]);
      const cipher = createCredentialCipher({
        keyId: "integration-fixture",
        key: Buffer.alloc(32, 7).toString("base64"),
      });
      const decrypt = vi.spyOn(cipher, "decrypt");
      const api = await harness.createAuthenticatedApi({
        aiAdapters: { openai: fixture.createAdapter(http.transport) },
        credentialCipher: cipher,
      });
      const otherApi = await harness.createAuthenticatedApi();
      const account = await harness.account(api);
      const reference = await save(api, account, "openai");
      const snapshot = await createControlledGame(api, account.cookie);
      const body = { ...turnCommand(snapshot, snapshot.gameId), ...reference };
      const pending = harness.post(api, account.cookie, `/games/${snapshot.gameId}/ai-turn`, body);
      await entered.promise;
      let replacementReference: SavedCredentialReference | undefined;

      try {
        const duplicate = await harness.post(
          api,
          account.cookie,
          `/games/${snapshot.gameId}/ai-turn`,
          body,
        );
        expect(duplicate.statusCode).toBe(409);
        expect(
          (await harness.postAsAccount(otherApi, account, "/credentials/revoke", reference))
            .statusCode,
        ).toBe(200);

        if (replacement !== "none") {
          replacementReference = await save(otherApi, account, "openai", {
            credentialId: reference.credentialId,
            apiKey: replacement === "late save" ? PROVIDER_KEY : "replacement-key",
          });
        }
      } finally {
        release.resolve();
      }

      const result = await pending;
      expect(result.statusCode, result.body).toBe(200);
      const current = gameSnapshotSchema.parse(result.json());
      expect(current).toMatchObject({
        state: stage === "valid" ? "active" : "paused",
        result: "*",
      });
      expect(current.moves).toHaveLength(stage === "valid" ? 1 : 0);
      const records = await invocations(api, account.cookie, snapshot.gameId);
      expect(records.turns[0]?.invalidOutputCount).toBe(stage === "invalid" ? 1 : 0);
      expect(records.turns[0]?.attempts.at(-1)).toMatchObject(
        stage === "valid"
          ? { outcome: "accepted" }
          : { outcome: "provider_error", error: { code: "provider_auth" }, usage: null },
      );
      expect(http.requests).toHaveLength(stage === "discovery" ? 1 : 2);
      expect(decrypt).toHaveBeenCalledTimes(stage === "discovery" ? 1 : 2);

      if (stage === "invalid" && replacement === "different key") {
        const step = await harness.post(api, account.cookie, `/games/${snapshot.gameId}/ai-turn`, {
          ...turnCommand(current, current.gameId),
          step: true,
          ...replacementReference,
        });
        expect(step.json()).toMatchObject({ state: "paused", moves: [{ uci: "e2e4" }] });
        expect(http.requests).toHaveLength(4);
        expect(fixture.credential(http.requests.at(-1)!)).toBe("Bearer replacement-key");
      }

      if (stage === "valid" && replacement === "none") {
        const next = await harness.post(api, account.cookie, `/games/${snapshot.gameId}/ai-turn`, {
          ...turnCommand(current, current.gameId),
          ...reference,
        });
        expect(next.json()).toMatchObject({ state: "paused" });
        expect(http.requests).toHaveLength(2);
      }
    },
  );

  it("keeps lifecycle fencing for an in-flight saved-key result", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const http = mockHttp([
      ...openAiFixture.catalog([openAiFixture.modelId]),
      async () => {
        entered.resolve();
        await release.promise;

        return openAiFixture.completion(JSON.stringify({ move: "e2e4" }));
      },
    ]);
    const api = await harness.createAuthenticatedApi({
      aiAdapters: { openai: openAiFixture.createAdapter(http.transport) },
    });
    const account = await harness.account(api);
    const reference = await save(api, account, "openai");
    const snapshot = await createControlledGame(api, account.cookie);
    const pending = harness.post(api, account.cookie, `/games/${snapshot.gameId}/ai-turn`, {
      ...turnCommand(snapshot, snapshot.gameId),
      ...reference,
    });
    await entered.promise;

    try {
      expect(
        (
          await harness.post(
            api,
            account.cookie,
            `/games/${snapshot.gameId}/lifecycle`,
            control(snapshot, "pause", snapshot.gameId),
          )
        ).statusCode,
      ).toBe(200);
    } finally {
      release.resolve();
    }

    expect((await pending).statusCode).toBe(409);
    const records = await invocations(api, account.cookie, snapshot.gameId);
    expect(records.turns[0]?.attempts[0]?.outcome).toBe("discarded");
    expect(http.requests).toHaveLength(2);
  });

  it.each(fixtures)(
    "pauses for $provider credential rejection and permits explicit session-key recovery",
    async (fixture) => {
      const http = mockHttp([
        ...fixture.catalog([fixture.modelId]),
        fixture.failure("authentication"),
        ...fixture.catalog([fixture.modelId]),
        fixture.completion(JSON.stringify({ move: "e2e4" })),
      ]);
      const api = await harness.createAuthenticatedApi({
        aiAdapters: { [fixture.provider]: fixture.createAdapter(http.transport) },
      });
      const account = await harness.account(api);
      const reference = await save(api, account, fixture.provider);
      const snapshot = await createControlledGame(api, account.cookie, fixture);
      const pausedResponse = await harness.post(
        api,
        account.cookie,
        `/games/${snapshot.gameId}/ai-turn`,
        { ...turnCommand(snapshot, snapshot.gameId), ...reference },
      );
      const paused = gameSnapshotSchema.parse(pausedResponse.json());
      expect(paused).toMatchObject({ state: "paused", result: "*", moves: [] });
      expect((await invocations(api, account.cookie, snapshot.gameId)).turns[0]).toMatchObject({
        invalidOutputCount: 0,
        attempts: [{ error: { code: "provider_auth" } }],
      });
      const resumed = gameSnapshotSchema.parse(
        (
          await harness.post(
            api,
            account.cookie,
            `/games/${snapshot.gameId}/lifecycle`,
            control(paused, "resume", paused.gameId),
          )
        ).json(),
      );
      const result = await harness.post(api, account.cookie, `/games/${snapshot.gameId}/ai-turn`, {
        ...turnCommand(resumed, resumed.gameId),
        apiKey: "replacement-session-key",
      });
      expect(result.json()).toMatchObject({ state: "active", moves: [{ uci: "e2e4" }] });
      expect(fixture.credential(http.requests.at(-1)!)).toContain("replacement-session-key");
    },
  );

  it.each(
    [anthropicFixture, googleFixture, openRouterFixture].flatMap((fixture) =>
      (["saved", "session-only"] as const).map((source) => ({ fixture, source })),
    ),
  )(
    "stops $fixture.provider pagination when $source access is revoked",
    async ({ fixture, source }) => {
      const pages = fixture.catalog([fixture.modelId, "future-text-model"]);
      expect(pages.length).toBeGreaterThan(1);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const http = mockHttp([
        async () => {
          entered.resolve();
          await release.promise;

          return pages[0] as Response;
        },
        ...pages.slice(1),
      ]);
      const api = await harness.createAuthenticatedApi({
        aiAdapters: { [fixture.provider]: fixture.createAdapter(http.transport) },
      });
      const account = await harness.account(api);
      const credential =
        source === "saved" ? await save(api, account, fixture.provider) : { apiKey: PROVIDER_KEY };
      const pending = harness.post(api, account.cookie, "/providers/models", {
        provider: fixture.provider,
        ...credential,
      });
      await entered.promise;

      try {
        const revoked =
          source === "saved"
            ? await harness.postAsAccount(api, account, "/credentials/clear", { confirm: true })
            : await harness.post(api, account.cookie, "/api/auth/sign-out", {});
        expect(revoked.statusCode).toBe(200);
      } finally {
        release.resolve();
      }

      const result = await pending;
      expect(http.requests).toHaveLength(1);

      if (source === "saved") {
        expect(result.json()).toEqual({ ok: false, error: { code: "provider_auth" } });
      } else {
        expect(result.statusCode).toBe(401);
        expect(result.json()).toMatchObject({ code: "UNAUTHORIZED" });
        const telemetry = await api.app.inject("/internal/operations");
        expect(operationsSnapshotSchema.parse(telemetry.json()).counters.providerUnavailable).toBe(
          0,
        );
      }
    },
  );

  it("resolves identical credential IDs only within the current account", async () => {
    const http = mockHttp([
      ...openAiFixture.catalog([openAiFixture.modelId]),
      ...openAiFixture.catalog([openAiFixture.modelId]),
    ]);
    const api = await harness.createAuthenticatedApi({
      aiAdapters: { openai: openAiFixture.createAdapter(http.transport) },
    });
    const first = await harness.account(api);
    const second = await harness.account(api);
    const reference = await save(api, first, "openai");
    const secondReference = await save(api, second, "openai", {
      credentialId: reference.credentialId,
      apiKey: "second-account-key",
    });

    for (const [account, selected] of [
      [first, reference],
      [second, secondReference],
    ] as const) {
      expect(
        (
          await harness.post(api, account.cookie, "/providers/models", {
            provider: "openai",
            credentialId: selected.credentialId.toUpperCase(),
            credentialGeneration: selected.credentialGeneration.toUpperCase(),
          })
        ).json(),
      ).toMatchObject({ ok: true });
    }

    expect(openAiFixture.credential(http.requests[0]!)).toBe(`Bearer ${PROVIDER_KEY}`);
    expect(openAiFixture.credential(http.requests[1]!)).toBe("Bearer second-account-key");
  });

  it.each(["missing", "wrong"] as const)(
    "fails closed with a %s deployment key while session-only access remains usable",
    async (kind) => {
      const savingApi = await harness.createAuthenticatedApi();
      const account = await harness.account(savingApi);
      const reference = await save(savingApi, account, "openai");
      const http = mockHttp(openAiFixture.catalog([openAiFixture.modelId]));
      const api = await harness.createAuthenticatedApi({
        credentialCipher:
          kind === "missing"
            ? null
            : createCredentialCipher({
                keyId: "integration-fixture",
                key: Buffer.alloc(32, 8).toString("base64"),
              }),
        aiAdapters: { openai: openAiFixture.createAdapter(http.transport) },
      });
      expect(
        (
          await harness.post(api, account.cookie, "/providers/models", {
            provider: "openai",
            ...reference,
          })
        ).json(),
      ).toEqual({ ok: false, error: { code: "provider_auth" } });
      expect(http.requests).toHaveLength(0);
      expect(
        (
          await harness.post(api, account.cookie, "/providers/models", {
            provider: "openai",
            apiKey: PROVIDER_KEY,
          })
        ).json(),
      ).toMatchObject({ ok: true });
      expect(http.requests).toHaveLength(1);
    },
  );

  it("authorizes the account, profile, game, seat and controller before any decryption", async () => {
    const cipher = createCredentialCipher({
      keyId: "integration-fixture",
      key: Buffer.alloc(32, 7).toString("base64"),
    });
    const decrypt = vi.spyOn(cipher, "decrypt");
    const http = mockHttp([]);
    const api = await harness.createAuthenticatedApi({
      credentialCipher: cipher,
      aiAdapters: { openai: openAiFixture.createAdapter(http.transport) },
    });
    const account = await harness.account(api);
    const other = await harness.account(api);
    const incomplete = await harness.account(api, false);
    const guest = await harness.guest(api);
    const reference = await save(api, account, "openai");
    const snapshot = await createControlledGame(api, account.cookie);

    for (const [cookie, changes, status] of [
      [other.cookie, {}, 404],
      [incomplete.cookie, {}, 403],
      [guest.cookie, {}, 404],
      [account.cookie, { controllerId: randomUUID() }, 409],
      [account.cookie, { expectedVersion: 999 }, 409],
      [account.cookie, { apiKey: PROVIDER_KEY }, 400],
    ] as const) {
      const response = await harness.post(api, cookie, `/games/${snapshot.gameId}/ai-turn`, {
        ...turnCommand(snapshot, snapshot.gameId),
        ...reference,
        ...changes,
      });
      expect(response.statusCode, response.body).toBe(status);
    }

    expect(
      (
        await harness.post(api, incomplete.cookie, "/providers/models", {
          provider: "openai",
          ...reference,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await harness.post(api, guest.cookie, "/providers/models", {
          provider: "openai",
          ...reference,
        })
      ).json(),
    ).toEqual({ ok: false, error: { code: "provider_auth" } });
    const human = await harness.createGame(api, other.cookie, {
      mode: "ai_vs_human",
      seats: {
        white: { type: "human" },
        black: { type: "ai", provider: "openai", modelId: openAiFixture.modelId, parameters: {} },
      },
    });
    expect(
      (
        await harness.post(api, other.cookie, `/games/${human.snapshot.gameId}/ai-turn`, {
          ...turnCommand(human.snapshot, human.snapshot.gameId),
          ...reference,
        })
      ).statusCode,
    ).toBe(403);
    expect(decrypt).not.toHaveBeenCalled();
    expect(http.requests).toHaveLength(0);
  });
});
