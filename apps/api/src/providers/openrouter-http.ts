import type { BillingUsage, ProviderFailure, TokenUsage } from "@neurochess/contracts";
import { z } from "zod";

import type { ProviderRequestAccess } from "./adapter.js";
import { normalizeBilling } from "./billing.js";
import { type ProviderJsonResult, requestProviderJson } from "./transport.js";

const errorSchema = z.object({
  error: z.object({
    code: z.number().int().min(400).max(599),
    metadata: z
      .object({
        error_type: z.string().min(1).max(128).nullish(),
        provider_name: z.string().min(1).max(256).nullish(),
        provider_code: z.string().max(128).nullish(),
      })
      .nullish(),
  }),
});
const count = z.number().int().nonnegative().nullish();
export const openRouterUsageSchema = z
  .object({
    prompt_tokens: count,
    completion_tokens: count,
    total_tokens: count,
  })
  .nullish()
  .transform((usage): TokenUsage | null =>
    usage == null
      ? null
      : {
          inputTokens: usage.prompt_tokens ?? null,
          outputTokens: usage.completion_tokens ?? null,
          totalTokens: usage.total_tokens ?? null,
        },
  );
type JsonResult = ProviderJsonResult & {
  usage?: TokenUsage | null;
  billing?: BillingUsage;
};
type OpenRouterOperation = { body: object } | { offset: number };
const invalidResponse: ProviderFailure = {
  code: "provider_unavailable",
  reason: "invalid_response",
};

function httpFailure(
  status: number,
  generation: boolean,
  error?: z.infer<typeof errorSchema>["error"],
): ProviderFailure {
  const type = error?.metadata?.error_type;
  const code = error?.code ?? status;
  // Typed router envelopes can wrap an upstream failure even under HTTP 200/502.
  switch (type) {
    case "refusal":
      if (generation) return { code: "model_invalid", reason: "refusal" };
      break;
    case "max_tokens_exceeded":
      if (generation) return { code: "model_invalid", reason: "truncated_output" };
      break;
    case "rate_limit_exceeded":
    case "payment_required":
    case "token_limit_exceeded":
      return { code: "provider_quota" };
    case "timeout":
      return { code: "provider_timeout" };
    case "not_found":
      if (generation) return { code: "provider_unavailable", reason: "unsupported_model" };
      break;
    case "provider_unavailable":
      return invalidResponse;
  }
  if (type != null) return { code: "provider_unavailable", reason: "upstream" };

  if (code === 401) {
    // An upstream credential failure does not mean the user's OpenRouter key is invalid.
    return error?.metadata?.provider_name != null ||
      error?.metadata?.provider_code != null ||
      status === 200
      ? { code: "provider_unavailable", reason: "upstream" }
      : { code: "provider_auth" };
  }

  if (code === 402 || code === 429) return { code: "provider_quota" };
  if (code === 408 || code === 504) return { code: "provider_timeout" };

  if (generation && code === 404) {
    return { code: "provider_unavailable", reason: "unsupported_model" };
  }

  // HTTP 403 also covers guardrails and external moderation; prose cannot establish a model refusal.
  return { code: "provider_unavailable", reason: "upstream" };
}

export async function openRouterRequest(
  transport: typeof fetch,
  input: ProviderRequestAccess,
  operation: OpenRouterOperation,
): Promise<JsonResult> {
  const generation = "body" in operation;
  const url = new URL(
    `https://openrouter.ai/api/v1/${generation ? "chat/completions" : "models/user"}`,
  );

  if (!generation) {
    url.searchParams.set("offset", String(operation.offset));
    url.searchParams.set("limit", "1000");
  }

  const response = await requestProviderJson(transport, input, {
    url,
    headers: { Authorization: `Bearer ${input.apiKey}` },
    body: generation ? operation.body : undefined,
  });
  if ("error" in response) return response;
  const raw = response.value;
  const hasError = typeof raw === "object" && raw !== null && "error" in raw;
  if (response.ok && !hasError) return { ok: true, value: raw };
  const error = errorSchema.safeParse(raw);
  if (response.ok && !error.success) return { ok: false, error: invalidResponse };
  const usage = z.object({ usage: openRouterUsageSchema }).safeParse(raw);
  if (error.success && !usage.success) return { ok: false, error: invalidResponse };

  return {
    ok: false,
    error: httpFailure(response.status, generation, error.data?.error),
    usage: usage.data?.usage ?? null,
    ...(generation ? { billing: normalizeBilling("openrouter", "", raw) } : {}),
  };
}
