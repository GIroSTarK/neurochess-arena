import { authOAuthProviderSchema } from "@neurochess/contracts";
import type { FastifySchema } from "fastify";

import { buildApp } from "../../apps/api/src/app.js";
import { AUTH_BASE_PATH } from "../../apps/api/src/auth/constants.js";
import { type AuthOperation, authRoutes } from "../../apps/api/src/auth/operations.js";
import { createRoomEvents } from "../../apps/api/src/realtime/room-events.js";

export interface Route {
  schema: FastifySchema;
  auth?: AuthOperation;
}

function unavailable(): never {
  throw new Error("Spec generation must not execute a request");
}

export async function collectRoutes() {
  const routes = new Map<string, Route>();
  const guests = { ttlSeconds: 60, authenticate: unavailable, bootstrap: unavailable };
  const auth = {
    baseURL: "https://api.invalid",
    emailEnabled: true,
    oauthProviders: authOAuthProviderSchema.options,
    resolve: unavailable,
    handle: unavailable,
  };
  const app = await buildApp({
    webOrigin: "https://web.invalid",
    readiness: { check: unavailable },
    auth,
    profiles: { read: unavailable, update: unavailable },
    credentials: { list: unavailable, save: unavailable, revoke: unavailable, clear: unavailable },
    analysis: { read: unavailable, write: unavailable },
    rooms: {
      authorize: unavailable,
      currentProjection: unavailable,
      issueCreationOperation: unavailable,
      create: unavailable,
      resolve: unavailable,
      join: unavailable,
      invitation: unavailable,
      read: unavailable,
    },
    roomEvents: createRoomEvents(),
    providerApi: { guests, models: unavailable },
    gameApi: {
      guests,
      games: {
        expireControllers: async () => undefined,
        cleanupSharedRooms: async () => undefined,
        sandboxEnabled: false,
        createSandbox: unavailable,
        unfinished: unavailable,
        createAi: unavailable,
        unfinishedGame: unavailable,
        controller: unavailable,
        aiTurn: unavailable,
        lifecycle: unavailable,
        move: unavailable,
        gameRouting: unavailable,
        snapshot: unavailable,
        details: unavailable,
        invocations: unavailable,
        pollInvocations: unavailable,
        replay: unavailable,
        pgn: unavailable,
        history: unavailable,
        clearHistory: unavailable,
        deleteGame: unavailable,
      },
    },
    onRoute({ method, url, schema, isGeneratedHeadRoute }) {
      if (isGeneratedHeadRoute) return;
      if (!schema) throw new Error(`Missing schema for ${url}`);
      for (const verb of Array.isArray(method) ? method : [method]) {
        routes.set(`${verb} ${url}`, { schema });
      }
    },
  });
  try {
    await app.ready();
    // The auth bridge validates its own allowlist inside a single Fastify wildcard.
    for (const [key, operation] of authRoutes(auth)) {
      const wildcard = routes.get(`${operation.method} ${AUTH_BASE_PATH}/*`);
      if (!wildcard) throw new Error(`Missing auth bridge for ${key}`);
      routes.set(key, {
        auth: operation,
        schema: {
          ...wildcard.schema,
          ...(operation.method === "GET"
            ? { querystring: operation.query }
            : { body: operation.body }),
        },
      });
    }
    routes.delete(`GET ${AUTH_BASE_PATH}/*`);
    routes.delete(`POST ${AUTH_BASE_PATH}/*`);
    return routes;
  } finally {
    await app.close();
  }
}
