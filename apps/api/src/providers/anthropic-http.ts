import type { ProviderFailure } from "@neurochess/contracts";
import { z } from "zod";

import type { ProviderRequestAccess } from "./adapter.js";
import { type ProviderJsonResult, requestProviderJson } from "./transport.js";

const errorSchema = z.object({
  type: z.literal("error"),
  error: z.object({ type: z.string().min(1).max(128) }),
});

function httpFailure(status: number, path: "models" | "messages", type?: string): ProviderFailure {
  if (
    status === 401 ||
    status === 403 ||
    type === "authentication_error" ||
    type === "permission_error"
  ) {
    return { code: "provider_auth" };
  }

  if (status === 402 || status === 429 || type === "billing_error" || type === "rate_limit_error") {
    return { code: "provider_quota" };
  }

  if (status === 408 || status === 504 || type === "timeout_error") {
    return { code: "provider_timeout" };
  }

  if (path === "messages" && (status === 404 || type === "not_found_error")) {
    return { code: "provider_unavailable", reason: "unsupported_model" };
  }

  return { code: "provider_unavailable", reason: "upstream" };
}

export async function anthropicRequest(
  transport: typeof fetch,
  path: "models" | "messages",
  input: ProviderRequestAccess,
  options: { body?: object; afterId?: string } = {},
): Promise<ProviderJsonResult> {
  const url = new URL(`https://api.anthropic.com/v1/${path}`);

  if (path === "models") {
    url.searchParams.set("limit", "1000");
    if (options.afterId !== undefined) url.searchParams.set("after_id", options.afterId);
  }

  const response = await requestProviderJson(transport, input, {
    url,
    headers: { "x-api-key": input.apiKey, "anthropic-version": "2023-06-01" },
    body: options.body,
  });
  if ("error" in response) return response;
  const error = errorSchema.safeParse(response.value);
  if (response.ok && !error.success) return { ok: true, value: response.value };

  return { ok: false, error: httpFailure(response.status, path, error.data?.error.type) };
}
