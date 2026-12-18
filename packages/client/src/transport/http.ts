import {
  authErrorResponseSchema,
  type HttpErrorResponse,
  invalidRequestResponseSchema,
  matchesHttpError,
  rateLimitResponseSchema,
} from "@neurochess/contracts";
import type { z } from "zod";

import {
  IdentityVerificationFailure,
  RequestRateLimitFailure,
  type ResponseMetadata,
} from "../errors.js";
import { type VerifyIdentity, waitForVerification } from "../identity.js";

export type HttpFailureKind = "network" | "timeout" | "malformed" | "cancelled";

interface HttpErrorAdapter<Payload, Context> {
  readonly schema: z.ZodType<Payload>;
  failure(kind: HttpFailureKind): Error;
  isFailure(error: unknown): error is Error;
  fromResponse(
    payload: Payload | z.infer<typeof invalidRequestResponseSchema>,
    context: Context | undefined,
    metadata: ResponseMetadata,
  ): Error;
}

interface HttpOptions<Payload, Context> {
  readonly baseUrl: string | URL;
  readonly fetch?: typeof fetch;
  readonly errors: HttpErrorAdapter<Payload, Context>;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly headers?: Readonly<Record<string, string>>;
  readonly checkAccess?: () => void;
  readonly beforeRequest?: VerifyIdentity;
  readonly afterResponse?: VerifyIdentity;
  readonly timeoutAfterPreparation?: boolean;
}

export interface RequestOptions<Context> {
  readonly beforeRequest?: VerifyIdentity;
  readonly afterResponse?: VerifyIdentity;
  readonly successStatus?: number;
  readonly accept?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly errorContext?: Context | undefined;
  readonly expectedAccount?: string | undefined;
  readonly acceptStatus?: number;
  readonly onHeaders?: (headers: Headers) => void;
}

const cooldownScopes = new WeakMap<object, Map<string, number>>();
const limitedResponse = rateLimitResponseSchema.or(authErrorResponseSchema);

// Only the diagnostic ID is optional. Never wait out an AI turn deadline for a proxy body.
async function rateLimitRequestId(
  response: Response,
  signal: AbortSignal,
  method: string,
  path: string,
) {
  if (!response.body || response.body.locked || signal.aborted) return undefined;
  const reader = response.body.getReader();
  const deadline = new AbortController();
  const reading = AbortSignal.any([signal, deadline.signal]);
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  const timer = setTimeout(() => deadline.abort(), 200);
  reading.addEventListener("abort", cancel, { once: true });
  try {
    const bytes = new Uint8Array(4096);
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (reading.aborted) return undefined;
      if (done) break;
      if (length + value.length > bytes.length) {
        cancel();
        return undefined;
      }
      bytes.set(value, length);
      length += value.length;
    }
    const parsed = limitedResponse.safeParse(
      JSON.parse(new TextDecoder().decode(bytes.subarray(0, length))),
    );
    return parsed.success && matchesHttpError(method, path, 429, parsed.data.code)
      ? parsed.data.requestId
      : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    reading.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

export function validated<T>(schema: z.ZodType<T>, value: unknown, failure: () => Error): T {
  const result = schema.safeParse(value);
  if (!result.success) throw failure();
  return result.data;
}

function isApiOrigin(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost")) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    url.pathname === "/"
  );
}

export function apiOrigin(value: string, failure: () => Error): URL {
  if (!isApiOrigin(value)) throw failure();
  return new URL(value);
}

export function createHttpRequest<Payload extends HttpErrorResponse, Context = never>(
  options: HttpOptions<Payload, Context>,
) {
  const fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
  const { errors } = options;
  const errorSchema = errors.schema.or(invalidRequestResponseSchema);
  // Route actions recreate clients. Cooldowns belong to their identity lifetime,
  // or to the page's fetch implementation for anonymous/public requests.
  const scope = options.signal ?? options.fetch ?? globalThis.fetch;
  let cooldowns = cooldownScopes.get(scope);
  if (!cooldowns) {
    cooldowns = new Map<string, number>();
    cooldownScopes.set(scope, cooldowns);
    const owned = cooldowns;
    options.signal?.addEventListener("abort", () => owned.clear(), { once: true });
  }
  const waits = cooldowns;

  return async function request<T>(
    path: string,
    schema: z.ZodType<T>,
    signal: AbortSignal,
    body?: unknown,
    requestOptions: RequestOptions<Context> = {},
  ): Promise<T> {
    const cancelled = () => signal.aborted || Boolean(options.signal?.aborted);
    const beforeRequest = requestOptions.beforeRequest ?? options.beforeRequest;
    const afterResponse = requestOptions.afterResponse ?? options.afterResponse;
    if (cancelled()) throw errors.failure("cancelled");
    for (const [key, until] of waits) if (until <= Date.now()) waits.delete(key);
    let endpoint: URL;
    try {
      endpoint = new URL(path, options.baseUrl);
    } catch {
      throw errors.failure("malformed");
    }
    const expectation =
      requestOptions.expectedAccount ?? options.headers?.["x-neurochess-expected-account"] ?? "";
    const method = body === undefined ? "GET" : "POST";
    const cooldownKey = JSON.stringify([endpoint.origin, method, endpoint.pathname, expectation]);
    const until = waits.get(cooldownKey);
    if (until !== undefined) {
      throw new RequestRateLimitFailure(Math.max(1, Math.ceil((until - Date.now()) / 1000)));
    }
    const abort = new AbortController();
    const aborted = () => abort.signal.aborted;
    const cancel = () => abort.abort();
    signal.addEventListener("abort", cancel, { once: true });
    options.signal?.addEventListener("abort", cancel, { once: true });
    const startTimeout = () =>
      setTimeout(cancel, requestOptions.timeoutMs ?? options.timeoutMs ?? 10_000);
    let timer = options.timeoutAfterPreparation ? undefined : startTimeout();
    let rejection: Error;
    try {
      options.checkAccess?.();
      if (beforeRequest) await waitForVerification(beforeRequest, abort.signal, "beforeRequest");
      if (cancelled()) throw errors.failure("cancelled");
      if (aborted()) throw errors.failure("timeout");
      // Credential verification has its own deadlines; its transport budget starts afterwards.
      if (options.timeoutAfterPreparation) timer = startTimeout();
      const response = await fetcher(endpoint, {
        method,
        credentials: "include",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        headers: {
          accept: requestOptions.accept ?? "application/json",
          ...requestOptions.headers,
          ...options.headers,
          ...(requestOptions.expectedAccount
            ? { "x-neurochess-expected-account": requestOptions.expectedAccount }
            : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: abort.signal,
      });
      if (aborted()) throw errors.failure("timeout");
      if (response.status === 429) {
        const header = response.headers.get("retry-after");
        const seconds = header && /^\d{1,4}$/.test(header) ? Number(header) : NaN;
        const retryAfter =
          Number.isInteger(seconds) && seconds >= 1 && seconds <= 3600 ? seconds : 60;
        const oldest = waits.keys().next().value;
        if (waits.size >= 64 && oldest !== undefined) waits.delete(oldest);
        waits.set(cooldownKey, Date.now() + retryAfter * 1000);
        const requestId = await rateLimitRequestId(
          response,
          abort.signal,
          method,
          endpoint.pathname,
        );
        throw new RequestRateLimitFailure(retryAfter, requestId);
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw errors.failure("malformed");
      }
      if (aborted()) throw errors.failure("timeout");
      // The response body is complete. Post-response verification has its own transport budget.
      clearTimeout(timer);
      if (response.ok || response.status === requestOptions.acceptStatus) {
        if (response.ok && response.status !== (requestOptions.successStatus ?? 200)) {
          throw errors.failure("malformed");
        }
        if (afterResponse) await waitForVerification(afterResponse, abort.signal, "afterResponse");
        if (cancelled()) throw errors.failure("cancelled");
        const result = validated(schema, payload, () => errors.failure("malformed"));
        requestOptions.onHeaders?.(response.headers);
        return result;
      }
      const error = validated(errorSchema, payload, () => errors.failure("malformed"));
      if (!matchesHttpError(method, endpoint.pathname, response.status, error.code)) {
        throw errors.failure("malformed");
      }
      // A conflict can disclose a private position just like a successful read.
      if (error.code === "GAME_CONFLICT" && afterResponse) {
        await waitForVerification(afterResponse, abort.signal, "afterResponse");
        if (cancelled()) throw errors.failure("cancelled");
      }
      rejection = errors.fromResponse(error, requestOptions.errorContext, {
        status: response.status,
        requestId: error.requestId,
      });
    } catch (error: unknown) {
      if (cancelled()) throw errors.failure("cancelled");
      if (error instanceof RequestRateLimitFailure) throw error;
      if (aborted()) throw errors.failure("timeout");
      if (error instanceof IdentityVerificationFailure) throw error;
      if (errors.isFailure(error)) throw error;
      // Retain neither exception text nor unvalidated server data at the transport boundary.
      throw errors.failure("network");
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      options.signal?.removeEventListener("abort", cancel);
    }
    // Mapping an access denial can abort the identity. Preserve the rejection that caused it.
    throw rejection;
  };
}
