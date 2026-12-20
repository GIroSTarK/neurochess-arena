import { STATUS_CODES } from "node:http";

import {
  authErrorResponseSchema,
  gameDetailsSchema,
  gameInvocationsSchema,
  gameViewMediaType,
  httpErrorStatus,
  httpRouteErrors,
  invalidRequestResponseSchema,
  invocationRevisionHeader,
  invocationRevisionSchema,
  matchesHttpError,
  pauseReasonHeader,
  pauseReasonSchema,
  timedInvocationsMediaType,
} from "@neurochess/contracts";
import type { OpenAPIV3_1 as OpenAPI } from "openapi-types";

import { authOperations } from "../../apps/api/src/auth/operations.js";

import { operations, type RouteKey } from "./operations.js";
import type { Route } from "./routes.js";
import type { responseSchemas } from "./schemas.js";

type Reference = ReturnType<typeof responseSchemas>["reference"];

function failure(
  envelope: OpenAPI.ReferenceObject | OpenAPI.SchemaObject,
  codes: string[],
): OpenAPI.ResponseObject {
  const schema = {
    allOf: [envelope, { type: "object" as const, properties: { code: { enum: codes } } }],
  };
  return { description: codes.join(", "), content: { "application/json": { schema } } };
}

function success(
  key: RouteKey,
  status: string,
  schema: unknown,
  ref: Reference,
): OpenAPI.ResponseObject {
  const operationId = operations[key]?.[0];
  const json = { schema: ref(schema, operationId && `${operationId}Response`) };
  if (key === "GET /games/:gameId/details") {
    return {
      description: "Request the v2 media type for viewer capabilities.",
      content: {
        "application/json": { schema: ref(gameDetailsSchema) },
        [gameViewMediaType]: json,
      },
    };
  }
  if (key === "GET /games/:gameId/invocations") {
    return {
      description: "Request the v2 media type for timing and conditional polling.",
      headers: {
        [invocationRevisionHeader]: {
          description: "Opaque v2 report revision.",
          schema: ref(invocationRevisionSchema),
        },
        [pauseReasonHeader]: {
          description: "Present only while paused.",
          schema: ref(pauseReasonSchema),
        },
      },
      content: {
        "application/json": { schema: ref(gameInvocationsSchema) },
        [timedInvocationsMediaType]: json,
      },
    };
  }
  return { description: STATUS_CODES[status] ?? "Success", content: { "application/json": json } };
}

function redirect(verify: boolean): OpenAPI.ResponseObject {
  return {
    description: verify
      ? "Email verified. HTML navigation also redirects on verification errors."
      : "OAuth callback. Supply state and exactly one of code or error.",
    headers: {
      Location: {
        required: true,
        description: verify
          ? "WEB_ORIGIN followed by /?auth=email-verified or /?auth=verification-error&code=AUTH_*"
          : "WEB_ORIGIN followed by /?auth=signed-in or /?auth=oauth-error&code=AUTH_OAUTH_*",
        schema: { type: "string", format: "uri" },
      },
    },
  };
}

export function responses(key: RouteKey, { schema, auth }: Route, ref: Reference) {
  const registered = schema.response as Record<string, unknown>;
  const result: Record<string, OpenAPI.ResponseObject> = {};
  if (auth) {
    if (auth.response === "callback" || auth === authOperations.verify) {
      result[303] = redirect(auth === authOperations.verify);
    } else {
      result[200] = success(key, "200", auth.response, ref);
    }
  } else {
    for (const [status, response] of Object.entries(registered)) {
      if (status.startsWith("2")) result[status] = success(key, status, response, ref);
    }
    if (!Object.keys(result).length) throw new Error(`Missing success schema for ${key}`);
  }

  // Fastify shares broad serializers across route families. Narrow each status to
  // the codes accepted by the client, including rejections before the handler.
  const codes = new Set([...httpRouteErrors[key], "INVALID_REQUEST", "RATE_LIMITED"] as const);
  const statuses = new Set(Array.from(codes, (code) => httpErrorStatus[code]));
  const [method = "", path = ""] = key.split(" ");
  for (const status of statuses) {
    const allowed = [...codes].filter((code) => matchesHttpError(method, path, status, code));
    const envelope =
      auth && status !== 429
        ? ref(authErrorResponseSchema)
        : ref(registered[status], auth ? "authRateLimit" : undefined);
    const body =
      status === 400 ? { anyOf: [envelope, ref(invalidRequestResponseSchema)] } : envelope;
    result[status] = failure(body, allowed);
    if (status === 429) {
      result[status].headers = {
        "Retry-After": {
          description:
            "Whole seconds to wait before retry. Retry writes only on explicit user action.",
          schema: { type: "integer", minimum: 1 },
        },
      };
    }
  }
  if (auth) {
    result["4XX"] = failure(ref(authErrorResponseSchema), ["AUTH_INVALID_REQUEST"]);
    result["5XX"] = failure(ref(authErrorResponseSchema), ["AUTH_UNAVAILABLE"]);
  }
  return result;
}
