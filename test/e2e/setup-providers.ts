import { type AiProvider, aiProviderSchema, type ModelDescriptor } from "@neurochess/contracts";

import type { AiAdapters } from "../../apps/api/src/games/ai-turn";
import type { MoveRequest } from "../../apps/api/src/providers/adapter";

import { retryControls } from "./retry-controls.js";

function setupModels(provider: AiProvider): ModelDescriptor[] {
  return [
    {
      provider,
      id: "fixture/model-a",
      name: "Model A (test fixture)",
      capabilities: {
        moveGeneration: "supported",
        parameters: {
          temperature: { min: 0, max: 2 },
          reasoningEffort: { values: ["low", "high"] },
          maxOutputTokens: { min: 16, max: 4096 },
        },
      },
    },
    {
      provider,
      id: "fixture/unknown",
      name: "fixture/unknown",
      capabilities: {
        moveGeneration: "unknown",
        parameters: { temperature: null, reasoningEffort: null, maxOutputTokens: null },
      },
    },
    {
      provider,
      id: "fixture/unsupported",
      name: "Unsupported model (test fixture)",
      capabilities: {
        moveGeneration: "unsupported",
        parameters: { temperature: null, reasoningEffort: null, maxOutputTokens: null },
      },
    },
    {
      provider,
      id: "fixture/long-" + "identifier".repeat(20),
      name: "Long test model with an independently configured experimental reasoning profile",
      capabilities: {
        moveGeneration: "supported",
        parameters: {
          temperature: null,
          reasoningEffort: null,
          maxOutputTokens: { min: 16, max: 4096 },
        },
      },
    },
  ];
}

export function setupProviders() {
  const { waitForRetry, installRetryControls } = retryControls();
  const attempts = new WeakMap<AbortSignal, number>();
  const aiAdapters: AiAdapters = Object.fromEntries(
    aiProviderSchema.options.map((provider) => [
      provider,
      {
        provider,
        async listModels({ apiKey }: { apiKey: string }) {
          if (apiKey === "rejected-fixture") {
            return { ok: false as const, error: { code: "provider_auth" as const } };
          }
          return {
            ok: true as const,
            models:
              apiKey === "empty-fixture"
                ? []
                : apiKey.startsWith("cost-")
                  ? [
                      {
                        ...setupModels(provider)[0]!,
                        id: "gpt-4.1-mini-2025-04-14",
                        name: "GPT-4.1 mini (test fixture)",
                      },
                    ]
                  : setupModels(provider),
          };
        },
        async requestMove(input: MoveRequest) {
          input.requestTimer?.start();
          if (
            Object.keys(input.context).sort().join(",") !== "color,fen,legalMoves,pgn,turn" ||
            /Stockfish|sf19-lite|Viewer note|opponent/i.test(JSON.stringify(input.context))
          ) {
            throw new Error("Provider context isolation failed");
          }
          if (input.apiKey === "slow-fixture") {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, 10_000);
              input.signal.addEventListener(
                "abort",
                () => {
                  clearTimeout(timer);
                  resolve();
                },
                { once: true },
              );
            });
          }
          const base = { durationMs: 1, usage: null, providerRequestId: null };
          if (input.apiKey === "expired-fixture") {
            return { ...base, ok: false as const, error: { code: "provider_auth" as const } };
          }
          if (input.apiKey === "quota-fixture") {
            return { ...base, ok: false as const, error: { code: "provider_quota" as const } };
          }
          const moveIndex =
            (Number(input.context.fen.split(" ")[5]) - 1) * 2 +
            (input.context.turn === "black" ? 1 : 0);
          const attempt = (attempts.get(input.signal) ?? 0) + 1;
          attempts.set(input.signal, attempt);
          if (input.apiKey === "slow-invalid-fixture" && attempt > 1) {
            await waitForRetry(attempt - 1, input.signal);
          }
          if (input.apiKey.startsWith("cost-")) {
            const zero =
              moveIndex === 0 && attempt === 3 && input.apiKey !== "cost-invalid-fixture";
            const dimensions = {
              inputTokens: zero ? 0 : 1000,
              cachedInputTokens: 0,
              outputTokens: zero ? 0 : 500,
            };
            const measured = {
              ...base,
              usage: {
                inputTokens: dimensions.inputTokens,
                outputTokens: dimensions.outputTokens,
                totalTokens: zero ? 0 : 1500,
              },
              billing: {
                status: "reported" as const,
                provider,
                pricingMatch:
                  input.apiKey === "cost-partial-fixture" && moveIndex % 2 === 1
                    ? ("tier_unknown" as const)
                    : ("standard" as const),
                dimensions:
                  input.apiKey === "cost-partial-fixture" && moveIndex === 0 && attempt === 2
                    ? { inputTokens: 1000, outputTokens: 500 }
                    : dimensions,
              },
            };
            if (input.apiKey === "cost-invalid-fixture" || (moveIndex === 0 && attempt < 3)) {
              return {
                ...measured,
                ok: false as const,
                error: { code: "model_invalid" as const, reason: "illegal_move" as const },
              };
            }
            return {
              ...measured,
              ok: true as const,
              output: { move: ["f2f3", "e7e5", "g2g4", "d8h4"][moveIndex]! },
            };
          }
          if (moveIndex === 0 && input.apiKey === "retry-fixture") {
            return attempt === 1
              ? {
                  ...base,
                  ok: false as const,
                  error: { code: "model_invalid" as const, reason: "illegal_move" as const },
                }
              : { ...base, ok: false as const, error: { code: "provider_quota" as const } };
          }
          if (input.apiKey === "telemetry-fixture" && moveIndex === 0 && attempt < 3) {
            return {
              ...base,
              usage: attempt === 1 ? { inputTokens: 10, outputTokens: 2, totalTokens: 12 } : null,
              ok: false as const,
              error: { code: "model_invalid" as const, reason: "illegal_move" as const },
            };
          }
          const line =
            input.apiKey === "promotion-fixture"
              ? ["a2a4", "h7h5", "a4a5", "h5h4", "a5a6", "h4h3", "a6b7", "h3g2", "b7a8n", "g2h1r"]
              : ["f2f3", "e7e5", "g2g4", "d8h4"];
          return {
            ...base,
            ...(input.apiKey === "telemetry-fixture" && moveIndex % 2 === 0
              ? { usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
              : {}),
            ok: true as const,
            output: {
              ...(input.apiKey === "telemetry-fixture" && moveIndex % 2 === 0
                ? {
                    commentary:
                      moveIndex === 0
                        ? '<img src=x onerror="alert(1)"> **Viewer note**'
                        : "Viewer note for g4.",
                  }
                : {}),
              move:
                input.apiKey === "invalid-fixture" || input.apiKey === "slow-invalid-fixture"
                  ? "a1a8"
                  : (line[moveIndex] ?? input.context.legalMoves[0] ?? "a1a8"),
            },
          };
        },
      },
    ]),
  );
  return { aiAdapters, installRetryControls };
}
