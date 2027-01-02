import SwaggerParser from "@apidevtools/swagger-parser";
import type { OpenAPIV3_1 as OpenAPI } from "openapi-types";

import { operations, type RouteKey, security, securitySchemes } from "./operations.js";
import { request } from "./requests.js";
import { responses } from "./responses.js";
import { collectRoutes } from "./routes.js";
import { responseSchemas } from "./schemas.js";

type Operation = ReturnType<typeof request> & {
  operationId: string;
  security: OpenAPI.SecurityRequirementObject[];
  responses: ReturnType<typeof responses>;
};

export async function openApiDocument() {
  const routes = await collectRoutes();
  const paths: Record<string, Partial<Record<"get" | "post", Operation>>> = {};
  const schemas = responseSchemas();
  const ids = new Set<string>();

  for (const key of routes.keys()) {
    if (!Object.hasOwn(operations, key)) throw new Error(`Unclassified route: ${key}`);
  }

  for (const key of Object.keys(operations) as RouteKey[]) {
    const operation = operations[key];
    if (!operation) continue;
    const route = routes.get(key);
    if (!route) throw new Error(`Missing registered route: ${key}`);
    const [operationId, access] = operation;

    if (route.auth && Boolean(route.auth.cookies) !== (access !== "anonymous")) {
      throw new Error(`Auth cookie policy mismatch: ${key}`);
    }

    if (ids.has(operationId)) throw new Error(`Duplicate operationId: ${operationId}`);
    ids.add(operationId);
    const path = key.slice(key.indexOf(" ") + 1).replace(/:(\w+)/g, "{$1}");
    const method = key.startsWith("POST ") ? "post" : "get";
    const item = (paths[path] ??= {});
    item[method] = {
      operationId,
      security: security[access],
      ...request(key, route, access),
      responses: responses(key, route, schemas.reference),
    };
  }

  const document = {
    openapi: "3.1.0",
    info: {
      title: "Neurochess Arena client HTTP API",
      version: "1.0.0",
      description:
        "Use credentialed HTTPS requests. Preserve Set-Cookie on login and renewal. Email and OAuth operations require the corresponding server configuration. See docs/reference/http-api.md for authorization, cross-field validation and recovery rules.",
    },
    paths,
    components: { securitySchemes, schemas: schemas.components() },
  };
  // The validator dereferences its input. Keep references in the distributed document.
  await SwaggerParser.validate(structuredClone(document) as OpenAPI.Document, {
    resolve: { external: false },
  });

  return document;
}
