import {
  expectedAccountSchema,
  gameIdentityIntentSchema,
  heartbeatVersionHeader,
  heartbeatVersionSchema,
  invocationRevisionHeader,
  invocationRevisionSchema,
  profileUpdateRequestSchema,
} from "@neurochess/contracts";
import type { OpenAPIV3_1 as OpenAPI } from "openapi-types";
import { z } from "zod";

import type { Access, RouteKey } from "./operations.js";
import type { Route } from "./routes.js";
import { input } from "./schemas.js";

function parameters(location: "query" | "path" | "header", schema: unknown) {
  if (schema === undefined) return [];
  const { properties, required } = input(schema);
  if (!properties) throw new Error(`Expected an object for ${location} parameters`);
  return Object.entries(properties).map(([name, field]) => ({
    name,
    in: location,
    required: required?.includes(name) ?? false,
    schema: field,
  }));
}

export function request(key: RouteKey, { schema, auth }: Route, access: Access) {
  const post = key.startsWith("POST ");
  const params: (Omit<OpenAPI.ParameterObject, "schema"> & {
    schema: OpenAPI.SchemaObject | OpenAPI.ReferenceObject;
  })[] = [
    ...parameters("path", schema.params),
    ...parameters("query", schema.querystring),
    ...parameters("header", schema.headers),
  ];
  const header = (name: string, field: z.ZodType, description: string, required = false) =>
    params.push({ in: "header", name, schema: input(field), description, required });

  if (post || auth) {
    header("Origin", z.url(), "Must exactly match the configured WEB_ORIGIN when present.", post);
  }
  if (access === "player" || access === "accountPlayer") {
    header(
      "X-Neurochess-Identity",
      gameIdentityIntentSchema,
      "Identity intent. Account intent blocks guest fallback.",
    );
  }
  const expected = "X-Neurochess-Expected-Account";
  const assertion = "Assert the observed account UUID. Cookies alone establish authority.";
  const registered = params.find((p) => p.name.toLowerCase() === expected.toLowerCase());
  if (registered) {
    registered.name = expected;
    registered.description = assertion;
  } else if (auth?.expectedAccount) {
    header(
      expected,
      auth.expectedAccount,
      assertion,
      !auth.expectedAccount.safeParse(undefined).success,
    );
  } else if (!auth && access !== "anonymous") {
    const guest = access === "bootstrap";
    header(
      expected,
      guest ? z.literal("guest") : expectedAccountSchema,
      guest
        ? "Reject bootstrap if an account is signed in."
        : "Assert the observed account UUID or guest identity. A mismatch rejects the request.",
    );
  }
  if (key === "POST /games/:gameId/controller") {
    header(
      heartbeatVersionHeader,
      heartbeatVersionSchema,
      "Heartbeat only. A matching version permits a compact response.",
    );
  }
  if (key === "GET /games/:gameId/invocations") {
    header(
      invocationRevisionHeader,
      invocationRevisionSchema,
      "Last revision for the negotiated v2 report. A match permits an unchanged response.",
    );
  }

  if (!post) return { parameters: params };
  const body = input(schema.body);
  if (schema.body === profileUpdateRequestSchema) body.minProperties = 1;
  return {
    parameters: params,
    requestBody: { required: true, content: { "application/json": { schema: body } } },
  };
}
