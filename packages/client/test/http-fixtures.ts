import type { GameSnapshot } from "@neurochess/contracts";

export function requestPath(input: RequestInfo | URL): string {
  return new URL(typeof input === "string" || input instanceof URL ? input : input.url).pathname;
}

export function requestBody(init: RequestInit | undefined): string {
  return typeof init?.body === "string" ? init.body : "";
}

export function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function errorResponse(
  code: string,
  status: number,
  currentSnapshot?: GameSnapshot,
): Response {
  return jsonResponse(
    {
      code,
      message: "server-message-canary-do-not-render",
      requestId: "test-request",
      ...(currentSnapshot ? { currentSnapshot } : {}),
    },
    status,
  );
}
