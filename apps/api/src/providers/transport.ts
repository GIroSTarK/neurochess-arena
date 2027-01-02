import { performance } from "node:perf_hooks";

import type { ProviderFailure } from "@neurochess/contracts";
import { z } from "zod";

import { observe, type Operations } from "../monitoring/operations.js";

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const timeoutCauseSchema = z.object({
  cause: z.object({
    code: z.enum(["UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]),
  }),
});

export type ProviderJsonResult =
  { ok: true; value: unknown } | { ok: false; error: ProviderFailure };

export interface ProviderRequestControl {
  readonly signal: AbortSignal;
  readonly beforeDispatch?: () => Promise<ProviderFailure | null>;
  readonly requestTimer?: ProviderRequestTimer;
}

type ProviderHttpResult =
  { ok: false; error: ProviderFailure } | { ok: boolean; status: number; value: unknown };

const invalidResponse = {
  ok: false,
  error: { code: "provider_unavailable", reason: "invalid_response" },
} as const;

// A catalog may span several pages. Exclude the authorization gap between them.
export class ProviderRequestTimer {
  private readonly operations: Operations | undefined;
  private started: number | null = null;
  private elapsed: number | null = null;

  constructor(operations?: Operations) {
    this.operations = operations;
  }

  start() {
    this.started = performance.now();
  }

  stop() {
    if (this.started === null) return;
    const duration = Math.max(0, performance.now() - this.started);
    this.elapsed = (this.elapsed ?? 0) + duration;
    this.started = null;
    observe(this.operations, (sink) => sink.duration("providerRequest", duration));
  }

  durationMs() {
    // Abort can settle callAdapter before the transport unwinds.
    this.stop();

    return this.elapsed === null ? null : Math.round(this.elapsed);
  }
}

export async function requestProviderJson(
  transport: typeof fetch,
  input: ProviderRequestControl,
  request: {
    readonly url: string | URL;
    readonly headers: Record<string, string>;
    readonly body?: object | undefined;
  },
): Promise<ProviderHttpResult> {
  const { signal, requestTimer } = input;
  const isAborted = () => signal.aborted;
  if (isAborted()) return { ok: false, error: cancellationFailure(signal) };
  // Local authorization exceptions must reach the caller without becoming provider failures.
  const denied = await input.beforeDispatch?.();
  if (denied) return { ok: false, error: denied };
  if (isAborted()) return { ok: false, error: cancellationFailure(signal) };

  let response: Response;

  try {
    const options: RequestInit = {
      method: request.body === undefined ? "GET" : "POST",
      headers: { ...request.headers, "Content-Type": "application/json" },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      signal,
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
    };
    requestTimer?.start();
    response = await transport(request.url, options);
  } catch (error) {
    requestTimer?.stop();

    return { ok: false, error: transportFailure(error, signal) };
  }

  let json: ProviderJsonResult;

  try {
    json = await readBoundedJson(response, signal, requestTimer);
  } catch {
    requestTimer?.stop();
    json = invalidResponse;
  }

  if (isAborted()) return { ok: false, error: cancellationFailure(signal) };
  // A non-2xx status can identify an upstream failure even without a usable error body.
  if (response.ok && !json.ok) return json;

  return { ok: response.ok, status: response.status, value: json.ok ? json.value : null };
}

export function cancellationFailure(signal: AbortSignal): ProviderFailure {
  return signal.reason instanceof DOMException && signal.reason.name === "TimeoutError"
    ? { code: "provider_timeout" }
    : { code: "provider_unavailable", reason: "cancelled" };
}

function transportFailure(error: unknown, signal: AbortSignal): ProviderFailure {
  if (signal.aborted) return cancellationFailure(signal);

  if (
    (error instanceof DOMException && error.name === "TimeoutError") ||
    timeoutCauseSchema.safeParse(error).success
  ) {
    return { code: "provider_timeout" };
  }

  return { code: "provider_unavailable", reason: "network" };
}

async function readBoundedJson(
  response: Response,
  signal: AbortSignal,
  timer?: ProviderRequestTimer,
): Promise<ProviderJsonResult> {
  if (!response.body) {
    timer?.stop();

    return invalidResponse;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    for (;;) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;

      try {
        chunk = await reader.read();
      } catch (error: unknown) {
        return { ok: false, error: transportFailure(error, signal) };
      }

      if (chunk.done) break;
      const value: unknown = chunk.value;
      if (!(value instanceof Uint8Array)) return invalidResponse;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) return invalidResponse;
      chunks.push(value);
    }

    timer?.stop();

    try {
      return {
        ok: true,
        value: JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
        ) as unknown,
      };
    } catch {
      return invalidResponse;
    }
  } finally {
    timer?.stop();
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
