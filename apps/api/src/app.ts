import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import {
  healthResponseSchema,
  invocationRevisionHeader,
  pauseReasonHeader,
  readinessResponseSchema,
  type SafeErrorResponse,
  safeErrorResponseSchema,
} from "@neurochess/contracts";
import Fastify, {
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
  LogController,
  type onRequestAsyncHookHandler,
  type onRouteHookHandler,
} from "fastify";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";

import { registerAnalysisRoutes } from "./analysis/routes.js";
import type { AnalysisService } from "./analysis/service.js";
import { registerAuthRoutes } from "./auth/routes.js";
import type { AccountAuth } from "./auth/service.js";
import { createControllerExpiration } from "./background/controller-expiration.js";
import { createRoomCleanup } from "./background/room-cleanup.js";
import { registerCredentialRoutes } from "./credentials/routes.js";
import type { CredentialService } from "./credentials/service.js";
import { type GameApiOptions, registerGameRoutes } from "./games/routes.js";
import {
  handleRateLimitError,
  registerRequestLimits,
  type RequestLimitOptions,
} from "./limits/http.js";
import { proxyTrust, registerProxyBoundary } from "./limits/proxy.js";
import { systemErrorMessages } from "./locales/en.js";
import { type ReadinessProbe, registerOperations } from "./monitoring/http.js";
import { createOperations, type Operations } from "./monitoring/operations.js";
import { registerProfileRoutes } from "./profiles/routes.js";
import type { ProfileService } from "./profiles/service.js";
import { type ProviderApiOptions, registerProviderRoutes } from "./providers/routes.js";
import type { RoomConnectionLimits } from "./realtime/connections.js";
import type { RoomEvents } from "./realtime/room-events.js";
import { registerRoomRealtime } from "./realtime/routes.js";
import { registerRoomRoutes } from "./rooms/routes.js";
import type { RoomService } from "./rooms/service.js";
import { registerSecurityHeaders, securityHeaders } from "./security.js";

export type { ReadinessProbe } from "./monitoring/http.js";

export interface BuildAppOptions {
  readonly operations?: Operations;
  readonly logger?: FastifyServerOptions["logger"];
  readonly serverFactory?: FastifyServerOptions["serverFactory"];
  readonly beforeRequestLimits?: onRequestAsyncHookHandler;
  readonly onRoute?: onRouteHookHandler;
  readonly readiness: ReadinessProbe;
  readonly webOrigin: string;
  readonly trustedProxyIp?: string;
  readonly requestLimits?: RequestLimitOptions;
  readonly gameApi?: Omit<GameApiOptions, "webOrigin" | "auth">;
  readonly providerApi?: Omit<ProviderApiOptions, "webOrigin" | "auth">;
  readonly auth?: AccountAuth;
  readonly profiles?: ProfileService;
  readonly credentials?: CredentialService;
  readonly analysis?: AnalysisService;
  readonly rooms?: RoomService;
  readonly roomEvents?: RoomEvents;
  readonly roomRealtimeLimits?: Partial<RoomConnectionLimits>;
}

export async function buildApp(options: BuildAppOptions) {
  const app = Fastify({
    logger: options.logger ?? false,
    logController: new LogController({ disableRequestLogging: true }),
    // Router errors bypass onSend and the global error handler and can echo the raw URL.
    frameworkErrors(error, request, reply) {
      reply.headers(securityHeaders);
      sendRequestError(error, request, reply);
    },
    bodyLimit: 1_048_576,
    requestTimeout: 30_000,
    connectionTimeout: 210_000,
    keepAliveTimeout: 5_000,
    trustProxy: proxyTrust(options.trustedProxyIp),
    ...(options.serverFactory ? { serverFactory: options.serverFactory } : {}),
  });
  const routes = app.withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  registerSecurityHeaders(app);
  registerProxyBoundary(app, options.webOrigin, options.trustedProxyIp);
  const operations = options.operations ?? createOperations();
  const checkReadiness = registerOperations(app, operations, options.readiness);

  await app.register(cookie);

  await app.register(cors, {
    methods: ["GET", "HEAD", "OPTIONS", "POST"],
    credentials: true,
    exposedHeaders: ["Retry-After", pauseReasonHeader, invocationRevisionHeader],
    origin(origin, callback) {
      callback(null, origin === options.webOrigin);
    },
  });

  if (options.beforeRequestLimits) app.addHook("onRequest", options.beforeRequestLimits);
  registerRequestLimits(app, options.requestLimits);
  if (options.onRoute) app.addHook("onRoute", options.onRoute);

  if (options.rooms && options.gameApi && options.roomEvents) {
    await app.register(registerRoomRealtime, {
      rooms: options.rooms,
      guests: options.gameApi.guests,
      webOrigin: options.webOrigin,
      events: options.roomEvents,
      operations,
      ...(options.auth ? { auth: options.auth } : {}),
      ...(options.roomRealtimeLimits ? { limits: options.roomRealtimeLimits } : {}),
    });
  }

  routes.get(
    "/health",
    {
      schema: {
        response: { 200: healthResponseSchema },
      },
    },
    async () => ({ status: "ok" as const }),
  );

  routes.get(
    "/ready",
    {
      schema: {
        response: {
          200: readinessResponseSchema,
          503: readinessResponseSchema,
        },
      },
    },
    async (_request, reply) =>
      (await checkReadiness())
        ? { status: "ready" as const }
        : reply.code(503).send({ status: "not_ready" as const }),
  );

  if (options.providerApi) {
    await app.register(registerProviderRoutes, {
      ...options.providerApi,
      webOrigin: options.webOrigin,
      ...(options.auth ? { auth: options.auth } : {}),
    });
  }

  if (options.gameApi) {
    const tasks = [
      createControllerExpiration(options.gameApi.games, app.log),
      createRoomCleanup(options.gameApi.games, app.log),
    ];
    app.addHook("onReady", async () => {
      await Promise.all(tasks.map((task) => task.start()));
    });
    app.addHook("preClose", async () => {
      for (const task of tasks) task.stopScheduling();
    });
    app.addHook("onClose", async () => {
      await Promise.all(tasks.map((task) => task.drain()));
    });

    if (options.analysis) {
      await app.register(registerAnalysisRoutes, {
        analysis: options.analysis,
        guests: options.gameApi.guests,
        webOrigin: options.webOrigin,
        ...(options.auth ? { auth: options.auth } : {}),
      });
    }
    if (options.rooms) {
      await app.register(registerRoomRoutes, {
        rooms: options.rooms,
        guests: options.gameApi.guests,
        webOrigin: options.webOrigin,
        ...(options.auth ? { auth: options.auth } : {}),
      });
    }
    await app.register(registerGameRoutes, {
      ...options.gameApi,
      webOrigin: options.webOrigin,
      ...(options.auth ? { auth: options.auth } : {}),
    });
  }

  if (options.auth) {
    if (options.credentials) {
      await app.register(registerCredentialRoutes, {
        auth: options.auth,
        credentials: options.credentials,
        webOrigin: options.webOrigin,
      });
    }
    await app.register(registerAuthRoutes, { auth: options.auth, webOrigin: options.webOrigin });
    if (options.profiles) {
      await app.register(registerProfileRoutes, {
        auth: options.auth,
        profiles: options.profiles,
        webOrigin: options.webOrigin,
      });
    }
  }

  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send(safeError("NOT_FOUND", request.id));
  });

  app.setErrorHandler((error, request, reply) => {
    if (handleRateLimitError(error, request, reply)) return;
    request.log.error({ err: error }, "Request failed");
    return sendRequestError(error, request, reply);
  });

  return app;
}

function sendRequestError(error: unknown, request: FastifyRequest, reply: FastifyReply) {
  const statusCode = errorStatusCode(error);
  const code = statusCode === 500 ? "INTERNAL_SERVER_ERROR" : "REQUEST_REJECTED";
  return reply.code(statusCode).send(safeError(code, request.id));
}

function safeError(code: keyof typeof systemErrorMessages, requestId: string): SafeErrorResponse {
  return safeErrorResponseSchema.parse({ code, message: systemErrorMessages[code], requestId });
}

function errorStatusCode(error: unknown): number {
  if (error === null || typeof error !== "object" || !("statusCode" in error)) {
    return 500;
  }

  const { statusCode } = error;
  return typeof statusCode === "number" && statusCode >= 400 && statusCode < 500 ? statusCode : 500;
}
