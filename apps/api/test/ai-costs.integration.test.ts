import { performance } from "node:perf_hooks";

import type { AiGameConfiguration } from "@neurochess/contracts";
import { games, modelInvocations } from "@neurochess/database";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createGameService } from "../src/games/service.js";
import { createOpenAiAdapter } from "../src/providers/openai.js";

import { access, control, turnCommand } from "./ai-turn-helpers.js";
import { ApiHarness } from "./helpers.js";
import { type HttpStep, mockHttp } from "./providers/mock-http.js";
import { openAiCatalog, openAiResponse } from "./providers/openai-fixtures.js";

const modelId = "gpt-4.1-mini-2025-04-14";
const configuration: AiGameConfiguration = {
  mode: "ai_vs_human",
  seats: {
    white: { type: "ai", provider: "openai", modelId, parameters: {} },
    black: { type: "human" },
  },
};
function billed(text = '{"move":"e2e4"}') {
  return {
    ...openAiResponse(text),
    model: modelId,
    service_tier: "default",
    usage: {
      input_tokens: 100,
      output_tokens: 40,
      total_tokens: 140,
      input_tokens_details: { cached_tokens: 30 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  };
}
const harness = new ApiHarness();
afterEach(() => harness.dispose());

async function setup(steps: HttpStep[]) {
  const api = await harness.createApi();
  const owner = await harness.guest(api);
  const http = mockHttp([Response.json(openAiCatalog([modelId])), ...steps]);
  const service = createGameService(api.repository, {
    nodeEnv: "test",
    sandboxEnabled: true,
    aiAdapters: { openai: createOpenAiAdapter(http.transport) },
  });
  const { snapshot } = await service.createAi(owner.principal, configuration);
  await service.controller(owner.principal, {
    gameId: snapshot.gameId,
    controllerId: snapshot.gameId,
    expectedVersion: snapshot.version,
    action: "acquire",
  });
  return { api, service, principal: owner.principal, http, snapshot };
}

describe("durable private invocation estimates", () => {
  it("excludes pre-dispatch waits from HTTP measurements and times automatic retries once per command", async () => {
    const api = await harness.createApi();
    const { principal } = await harness.guest(api);
    let now = 0;
    const http = mockHttp([
      () => {
        now += 7;
        return Response.json(openAiCatalog([modelId]));
      },
      () => {
        now += 11;
        return Response.json(billed('{"move":"e2e5"}'));
      },
      () => {
        now += 13;
        return new Response(
          new ReadableStream(
            {
              pull(controller) {
                now += 17;
                controller.enqueue(new TextEncoder().encode(JSON.stringify(billed())));
                controller.close();
              },
            },
            { highWaterMark: 0 },
          ),
        );
      },
    ]);
    const adapter = createOpenAiAdapter(http.transport);
    const service = createGameService(api.repository, {
      nodeEnv: "test",
      sandboxEnabled: false,
      aiAdapters: {
        openai: {
          ...adapter,
          requestMove: (input) =>
            adapter.requestMove({
              ...input,
              async beforeDispatch() {
                const denied = await input.beforeDispatch!();
                now += 500;
                return denied;
              },
            }),
        },
      },
    });
    const { snapshot } = await service.createAi(principal, configuration);
    await service.controller(principal, {
      gameId: snapshot.gameId,
      controllerId: snapshot.gameId,
      expectedVersion: 0,
      action: "acquire",
    });
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      await service.aiTurn(principal, turnCommand(snapshot, snapshot.gameId), access());
    } finally {
      clock.mockRestore();
    }
    const read = await service.invocations(principal, snapshot.gameId);
    expect(read.turns[0]).toMatchObject({
      acceptedMovePly: 1,
      attempts: [
        {
          outcome: "model_invalid",
          durationMs: 511,
          timing: { catalogMs: 7, inferenceMs: 11, turnElapsedMs: 518 },
        },
        {
          outcome: "accepted",
          durationMs: 530,
          timing: { catalogMs: null, inferenceMs: 30, turnElapsedMs: 1048 },
        },
      ],
    });
    const { cost, usage } = read.turns[0]!.attempts[1]!;
    expect(cost).toMatchObject({
      status: "estimated",
      pricing: { version: "2026-10-11.1", rates: { inputTokens: "0.40" } },
    });
    await api.database.db
      .update(modelInvocations)
      .set({
        catalogMs: null,
        inferenceMs: null,
        turnElapsedMs: null,
      })
      .where(eq(modelInvocations.id, read.turns[0]!.attempts[1]!.id));
    const historical = await service.invocations(principal, snapshot.gameId);
    expect(historical.turns[0]!.attempts[1]).toMatchObject({
      timing: null,
      durationMs: 530,
      cost,
      usage,
    });
  });

  it.each(["catalog", "credential"])("has no inference latency on %s failure", async (failure) => {
    const { service, principal, snapshot, http } = await setup([]);
    // The guest cannot use a saved key, and a failed catalog must not reach inference.
    if (failure === "catalog") {
      http.transport.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    }
    await service.aiTurn(
      principal,
      turnCommand(snapshot, snapshot.gameId),
      failure === "catalog"
        ? access()
        : { credentialId: snapshot.gameId, signal: new AbortController().signal },
    );
    const attempt = (await service.invocations(principal, snapshot.gameId)).turns[0]?.attempts[0];
    expect(attempt).toMatchObject({
      outcome: "provider_error",
      usage: null,
      timing: { inferenceMs: null },
    });
    expect(attempt?.timing?.turnElapsedMs).toBeTypeOf("number");
    if (failure === "catalog") expect(attempt?.timing?.catalogMs).toBeTypeOf("number");
    else expect(attempt?.timing?.catalogMs).toBeNull();
    expect(http.transport).toHaveBeenCalledTimes(failure === "catalog" ? 1 : 0);
  });

  it("persists invalid and accepted attempts atomically, deduplicates and reads without provider calls", async () => {
    const { api, service, principal, http, snapshot } = await setup([
      Response.json(billed('{"move":"e2e5"}')),
      Response.json(billed()),
    ]);
    const command = turnCommand(snapshot, snapshot.gameId);
    const accepted = await service.aiTurn(principal, command, access());
    expect(accepted.moves).toHaveLength(1);
    const read = await service.invocations(principal, snapshot.gameId);
    expect(read.turns[0]).toMatchObject({
      invalidOutputCount: 1,
      acceptedMovePly: 1,
      attempts: [
        { outcome: "model_invalid", cost: { status: "estimated", amount: "0.000095000000" } },
        { outcome: "accepted", cost: { status: "estimated", amount: "0.000095000000" } },
      ],
    });
    await expect(service.aiTurn(principal, command, access())).rejects.toMatchObject({
      code: "GAME_CONFLICT",
    });
    expect(await service.invocations(principal, snapshot.gameId)).toEqual(read);
    expect(http.requests).toHaveLength(3);
    const terminal = await service.lifecycle(
      principal,
      control(accepted, "abort", accepted.gameId),
    );
    expect((await service.replay(principal, snapshot.gameId)).snapshot).toEqual(terminal);
    expect((await service.invocations(principal, snapshot.gameId)).turns).toEqual(read.turns);
    expect(http.requests).toHaveLength(3);
    expect(
      JSON.stringify(
        await api.repository.read((reader) => reader.getModelInvocations(snapshot.gameId)),
      ),
    ).not.toContain(access().apiKey);
    const outsider = await harness.guest(api);
    await expect(service.invocations(outsider.principal, snapshot.gameId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("keeps known failed usage and preserves a provider pause without invalid-output budget", async () => {
    const { service, principal, snapshot } = await setup([
      Response.json({ ...billed(), status: "failed", error: { code: "server_error" } }),
    ]);
    const paused = await service.aiTurn(
      principal,
      turnCommand(snapshot, snapshot.gameId),
      access(),
    );
    expect(paused.state).toBe("paused");
    expect(await service.invocations(principal, snapshot.gameId)).toMatchObject({
      turns: [
        {
          invalidOutputCount: 0,
          attempts: [
            { outcome: "provider_error", cost: { status: "estimated", amount: "0.000095000000" } },
          ],
        },
      ],
    });
  });

  it("pins pricing before dispatch and finalizes a late interrupted result only as discarded", async () => {
    const entered = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<Response>();
    const { api, service, principal, snapshot } = await setup([
      () => {
        entered.resolve();
        return reply.promise;
      },
    ]);
    const pending = service.aiTurn(principal, turnCommand(snapshot, snapshot.gameId), access());
    const settled = pending.catch((error: unknown) => error);
    await entered.promise;
    const [inFlight] = await api.repository.read((reader) =>
      reader.getModelInvocations(snapshot.gameId),
    );
    expect(inFlight).toMatchObject({
      pricingVersion: "2026-10-11.1",
      pricingRates: { inputTokens: "0.40" },
      costAmount: null,
    });
    const paused = await service.lifecycle(principal, control(snapshot, "pause", snapshot.gameId));
    expect(await service.invocations(principal, snapshot.gameId)).toMatchObject({
      turns: [
        {
          attempts: [
            {
              outcome: "interrupted",
              timing: null,
              cost: { status: "unavailable", reason: "dispatch_unknown" },
            },
          ],
        },
      ],
    });
    reply.resolve(Response.json(billed()));
    expect(await settled).toMatchObject({ code: "GAME_CONFLICT" });
    expect(await service.snapshot(principal, snapshot.gameId)).toEqual(paused);
    const after = await service.invocations(principal, snapshot.gameId);
    expect(after.turns[0]?.attempts[0]?.timing?.inferenceMs).toBeTypeOf("number");
    expect(after).toMatchObject({
      turns: [
        {
          invalidOutputCount: 0,
          attempts: [
            { outcome: "discarded", cost: { status: "estimated", amount: "0.000095000000" } },
          ],
        },
      ],
    });
    const [stored] = await api.repository.read((reader) =>
      reader.getModelInvocations(snapshot.gameId),
    );
    expect(
      await api.repository.write((tx) =>
        tx.finishModelInvocation(
          stored!.id,
          stored!.reservationId,
          {
            outcome: "discarded",
            errorCode: null,
            errorReason: null,
            durationMs: 1,
            inferenceMs: 1,
            catalogMs: null,
            turnElapsedMs: 1,
            usageReported: false,
            inputTokens: null,
            outputTokens: null,
            totalTokens: null,
            commentary: null,
            billingUsage: null,
            costAmount: "999.000000000000",
            costUnavailableReason: null,
          },
          true,
        ),
      ),
    ).toBe(false);
    expect(await service.invocations(principal, snapshot.gameId)).toEqual(after);
  });

  it("keeps a valid move when pricing is incomplete and preserves historical unknown records", async () => {
    const response = billed();
    const { api, service, principal, snapshot } = await setup([
      Response.json({ ...response, usage: { input_tokens: 100, output_tokens: 40 } }),
    ]);
    const accepted = await service.aiTurn(
      principal,
      turnCommand(snapshot, snapshot.gameId),
      access(),
    );
    expect(accepted.moves).toHaveLength(1);
    expect(await service.invocations(principal, snapshot.gameId)).toMatchObject({
      turns: [
        {
          attempts: [
            {
              outcome: "accepted",
              usage: { inputTokens: 100, outputTokens: 40, totalTokens: null },
              cost: { status: "unavailable", reason: "usage_incomplete" },
            },
          ],
        },
      ],
    });
    const [row] = await api.repository.read((reader) =>
      reader.getModelInvocations(snapshot.gameId),
    );
    await api.database.db
      .update(modelInvocations)
      .set({
        pricingVersion: null,
        pricingSource: null,
        pricingCheckedAt: null,
        pricingRates: null,
        pricingUnavailableReason: "legacy_record",
        billingUsage: null,
        costAmount: null,
        costUnavailableReason: "legacy_record",
      })
      .where(eq(modelInvocations.id, row!.id));
    expect(await service.invocations(principal, snapshot.gameId)).toMatchObject({
      turns: [{ attempts: [{ cost: { status: "unavailable", reason: "legacy_record" } }] }],
    });
    await api.database.db.delete(games).where(eq(games.id, snapshot.gameId));
    expect(
      await api.database.db.select().from(modelInvocations).where(eq(modelInvocations.id, row!.id)),
    ).toEqual([]);
  });

  it("does not recreate deleted games or cost records when a billed result arrives late", async () => {
    const entered = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<Response>();
    const { api, service, principal, snapshot } = await setup([
      () => {
        entered.resolve();
        return reply.promise;
      },
    ]);
    const pending = service
      .aiTurn(principal, turnCommand(snapshot, snapshot.gameId), access())
      .catch((error: unknown) => error);
    await entered.promise;
    const [attempt] = await api.repository.read((reader) =>
      reader.getModelInvocations(snapshot.gameId),
    );
    await api.database.db.delete(games).where(eq(games.id, snapshot.gameId));
    reply.resolve(Response.json(billed()));
    expect(await pending).toMatchObject({ code: "NOT_FOUND" });
    expect(
      await api.database.db
        .select()
        .from(modelInvocations)
        .where(eq(modelInvocations.id, attempt!.id)),
    ).toEqual([]);
  });
});
