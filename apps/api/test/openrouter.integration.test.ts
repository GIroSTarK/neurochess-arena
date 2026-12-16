import { gameSnapshotSchema } from "@neurochess/contracts";
import { describe, expect, it } from "vitest";

import { control } from "./ai-turn-helpers.js";
import { snapshot } from "./helpers.js";
import { PROVIDER_KEY } from "./providers/adapter-contract.js";
import { runProviderIntegrationContract } from "./providers/integration-contract.js";
import {
  createControlledProviderGame,
  post,
  records,
  turn,
  withProviderApi,
} from "./providers/integration-helpers.js";
import {
  openRouterCatalog,
  openRouterError,
  openRouterFixture,
  openRouterModel,
  openRouterResponse,
} from "./providers/openrouter-fixtures.js";

runProviderIntegrationContract({
  wire: openRouterFixture,
  catalog: () => Response.json(openRouterCatalog()),
  selectedParameters: { temperature: 0.2, reasoningEffort: "low", maxOutputTokens: 256 },
  effectiveParameters: { temperature: 0.2, reasoningEffort: "low", maxOutputTokens: 256 },
  black: { modelId: openRouterFixture.modelId, parameters: {}, effectiveParameters: {} },
  defaultParameters: {},
  defaultEffectiveParameters: {},
  credentialEcho: () =>
    Response.json({
      ...openRouterResponse(JSON.stringify({ move: "e2e4", commentary: PROVIDER_KEY }), {
        inputTokens: 100,
        outputTokens: 10,
        totalTokens: 140,
      }),
      id: PROVIDER_KEY,
    }),
  reportedUsage: { inputTokens: 100, outputTokens: 10, totalTokens: 140 },
  firstInvalid: "truncated_output",
  technicalLoss: {
    responses: () => [
      openRouterFixture.failure("truncated_output"),
      openRouterFixture.completion('{"move":"e2e5"}'),
      openRouterError(200, 403, { error_type: "refusal", raw: PROVIDER_KEY }),
    ],
    reasons: ["truncated_output", "illegal_move", "refusal"],
  },
  quota: () =>
    openRouterError(200, 429, {
      error_type: "rate_limit_exceeded",
      provider_name: "Upstream",
      raw: PROVIDER_KEY,
    }),
});

it("counts both forms of truncated output and preserves the budget across a network pause", async () => {
  const usage = { inputTokens: 0, outputTokens: 15, totalTokens: null };
  const text = "x".repeat(64_001);
  await withProviderApi(
    openRouterFixture,
    [
      Response.json(openRouterCatalog()),
      openRouterFixture.completion(text, usage, "truncated"),
      openRouterFixture.completion([text.slice(0, 32_000), text.slice(32_000)], usage, "truncated"),
      new TypeError("network"),
      Response.json(openRouterCatalog()),
      openRouterFixture.completion('{"move":"e2e5"}'),
    ],
    async ({ api, guest, http }) => {
      const initial = await createControlledProviderGame(api, guest, openRouterFixture);
      const response = await turn(api, guest, initial);
      expect(response.statusCode, response.body).toBe(200);
      const paused = gameSnapshotSchema.parse(response.json());
      expect(paused).toMatchObject({ state: "paused", result: "*", moves: [] });
      const truncated = {
        outcome: "model_invalid",
        error: { code: "model_invalid", reason: "truncated_output" },
        usage,
      };
      expect((await records(api, guest, initial.gameId)).turns).toMatchObject([
        {
          invalidOutputCount: 2,
          attempts: [
            truncated,
            truncated,
            {
              outcome: "provider_error",
              error: { code: "provider_unavailable", reason: "network" },
              usage: null,
            },
          ],
        },
      ]);
      const resume = await post(
        api,
        guest,
        `/games/${initial.gameId}/lifecycle`,
        control(paused, "resume", initial.gameId),
      );
      expect(resume.statusCode, resume.body).toBe(200);
      const result = await turn(api, guest, gameSnapshotSchema.parse(resume.json()));
      expect(result.statusCode, result.body).toBe(200);
      expect(gameSnapshotSchema.parse(result.json())).toMatchObject({
        state: "completed",
        terminationReason: "model_technical_loss",
        result: "0-1",
        moves: [],
      });
      const log = (await records(api, guest, initial.gameId)).turns[0]!;
      expect(log.invalidOutputCount).toBe(3);
      expect(log.attempts.at(-1)?.error).toEqual({ code: "model_invalid", reason: "illegal_move" });
      expect(http.transport).toHaveBeenCalledTimes(6);
    },
  );
});

describe("openrouter provider-specific live capabilities", () => {
  it("discovers aliases and persists their IDs through game creation and an accepted turn", async () => {
    const modelId = "~anthropic/claude-sonnet-latest";
    const catalog = () => Response.json(openRouterCatalog([openRouterFixture.modelId, modelId]));
    await withProviderApi(
      openRouterFixture,
      [catalog(), catalog(), Response.json(openRouterResponse('{"move":"e2e4"}'))],
      async ({ api, guest, http }) => {
        const discovery = await post(api, guest, "/providers/models", {
          provider: "openrouter",
          apiKey: PROVIDER_KEY,
        });
        expect(discovery.statusCode).toBe(200);
        expect(discovery.json()).toMatchObject({
          ok: true,
          models: [{ id: "anthropic/claude-sonnet-4" }, { id: modelId }],
        });
        const initial = await createControlledProviderGame(
          api,
          guest,
          openRouterFixture,
          {},
          modelId,
        );
        const response = await turn(api, guest, initial);
        expect(response.statusCode, response.body).toBe(200);
        expect((await snapshot(api, guest, initial.gameId)).moves.map(({ uci }) => uci)).toEqual([
          "e2e4",
        ]);
        expect((await openRouterFixture.readMove(http.requests[2]!)).modelId).toBe(modelId);
        expect((await records(api, guest, initial.gameId)).turns[0]!.attempts).toMatchObject([
          { modelId, outcome: "accepted" },
        ]);
      },
    );
  });

  it("rejects settings invalidated by fresh discovery before inference or invocation insertion", async () => {
    await withProviderApi(
      openRouterFixture,
      [
        Response.json({
          ...openRouterCatalog(),
          data: [{ ...openRouterModel(), top_provider: { max_completion_tokens: 100 } }],
        }),
      ],
      async ({ api, guest, http }) => {
        const initial = await createControlledProviderGame(api, guest, openRouterFixture, {
          maxOutputTokens: 256,
        });
        const response = await turn(api, guest, initial);
        expect(response.statusCode).toBe(422);
        expect(response.json()).toMatchObject({ code: "AI_PARAMETERS_INVALID" });
        expect((await records(api, guest, initial.gameId)).turns[0]!.attempts).toEqual([]);
        expect((await snapshot(api, guest, initial.gameId)).state).toBe("paused");
        expect(http.transport).toHaveBeenCalledTimes(1);
      },
    );
  });

  it("persists no speculative parameters for unknown capabilities", async () => {
    await withProviderApi(
      openRouterFixture,
      [
        Response.json(openRouterCatalog(["future-text-model"])),
        Response.json(openRouterResponse('{"move":"e2e4"}')),
      ],
      async ({ api, guest, http }) => {
        const initial = await createControlledProviderGame(
          api,
          guest,
          openRouterFixture,
          { maxOutputTokens: 9999, reasoningEffort: "max" },
          "future-text-model",
        );
        expect((await turn(api, guest, initial)).statusCode).toBe(200);
        const sent = (await openRouterFixture.readMove(http.requests[1]!)).parameters;
        expect(sent).toEqual({});
        expect(
          (await records(api, guest, initial.gameId)).turns[0]!.attempts[0]!.effectiveParameters,
        ).toEqual(sent);
      },
    );
  });

  it("pauses models that disappear or no longer advertise text output without inference", async () => {
    for (const catalog of [
      openRouterCatalog([]),
      {
        data: [
          {
            ...openRouterModel(),
            architecture: { input_modalities: ["text"], output_modalities: ["image"] },
          },
        ],
      },
    ]) {
      await withProviderApi(
        openRouterFixture,
        [Response.json(catalog)],
        async ({ api, guest, http }) => {
          const initial = await createControlledProviderGame(api, guest, openRouterFixture);
          const response = await turn(api, guest, initial);
          expect(response.statusCode, response.body).toBe(200);
          expect(response.json()).toMatchObject({ state: "paused", moves: [], result: "*" });
          expect((await records(api, guest, initial.gameId)).turns[0]).toMatchObject({
            invalidOutputCount: 0,
            attempts: [
              {
                outcome: "provider_error",
                error: { code: "provider_unavailable", reason: "unsupported_model" },
                usage: null,
                effectiveParameters: {},
              },
            ],
          });
          expect(http.transport).toHaveBeenCalledTimes(1);
        },
      );
    }
  });
});
