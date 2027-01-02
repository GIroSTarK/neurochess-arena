import type { ProviderFailure } from "@neurochess/contracts";
import { z } from "zod";

import type { ProviderRequestAccess } from "./adapter.js";
import { type ProviderJsonResult, requestProviderJson } from "./transport.js";

const errorSchema = z.object({
  error: z.object({ code: z.string().max(128).nullish(), param: z.string().max(128).nullish() }),
});

export function openAiFailure(
  status: number,
  code?: string | null,
  param?: string | null,
): ProviderFailure {
  if (status === 401 || status === 403 || code === "invalid_api_key") {
    return { code: "provider_auth" };
  }

  if (
    status === 429 ||
    [
      "rate_limit_exceeded",
      "insufficient_quota",
      "credit_balance_exhausted",
      "slow_down",
      "organization_spend_limit_exceeded",
      "project_spend_limit_exceeded",
      "organization_usage_limit_exceeded",
    ].includes(code ?? "")
  ) {
    return { code: "provider_quota" };
  }

  if (status === 408 || status === 504 || code === "request_timeout") {
    return { code: "provider_timeout" };
  }

  if (
    code === "model_not_found" ||
    code === "unsupported_model" ||
    (status === 400 && param === "model")
  ) {
    return { code: "provider_unavailable", reason: "unsupported_model" };
  }

  return { code: "provider_unavailable", reason: "upstream" };
}

export async function openAiRequest(
  transport: typeof fetch,
  path: "models" | "responses",
  input: ProviderRequestAccess,
  body?: object,
): Promise<ProviderJsonResult> {
  const response = await requestProviderJson(transport, input, {
    url: `https://api.openai.com/v1/${path}`,
    headers: { Authorization: `Bearer ${input.apiKey}` },
    body,
  });
  if ("error" in response) return response;
  if (response.ok) return { ok: true, value: response.value };
  const error = errorSchema.safeParse(response.value);

  return {
    ok: false,
    error: openAiFailure(response.status, error.data?.error.code, error.data?.error.param),
  };
}
