import {
  accountWriteHeadersSchema,
  aiControllerRequestSchema,
  aiErrorResponseSchema,
  aiGameConfigurationSchema,
  aiTurnRequestSchema,
  createGameRequestSchema,
  emptyQuerySchema,
  expectedAccountSchema,
  gameDeleteRequestSchema,
  gameDetailsSchema,
  gameHistoryClearRequestSchema,
  gameHistoryDeletedResponseSchema,
  gameHistoryQuerySchema,
  gameHistoryResponseSchema,
  gameParamsSchema,
  gamePgnResponseSchema,
  gameReplayResponseSchema,
  gameSnapshotSchema,
  gameViewMediaType,
  gameViewSchema,
  guestSessionRequestSchema,
  guestSessionResponseSchema,
  heartbeatResponseSchema,
  heartbeatVersionHeader,
  heartbeatVersionSchema,
  invocationResponseSchema,
  invocationRevisionHeader,
  invocationRevisionSchema,
  lifecycleCommandSchema,
  moveCommandSchema,
  pauseReasonHeader,
  timedInvocationsMediaType,
  unfinishedGameDetailsSchema,
  unfinishedGameResponseSchema,
} from "@neurochess/contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import type { AccountAuth } from "../auth/service.js";
import { authenticateGuestRequest, setGuestCookie } from "../guests/http.js";
import { GUEST_COOKIE_NAME, type GuestService } from "../guests/service.js";
import { publicPrincipalFor } from "../identity/http.js";
import type { Principal } from "../identity/principal.js";
import { AI_TURN_TIMEOUT_MS, providerRequestScope } from "../providers/request-scope.js";

import { GameRequestError } from "./errors.js";
import { gameErrorResponses, handleGameError } from "./http.js";
import type { GameService } from "./service.js";

export interface GameApiOptions {
  readonly auth?: AccountAuth;
  readonly games: GameService;
  readonly guests: GuestService;
  readonly webOrigin: string;
  readonly turnTimeoutMs?: number;
}

function requestsProjection(request: FastifyRequest, mediaType: string) {
  return request.headers.accept?.split(",").some((type) => type.trim() === mediaType);
}

export async function registerGameRoutes(
  app: FastifyInstance,
  options: GameApiOptions,
): Promise<void> {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  let sweeping: Promise<void> | undefined;
  const sweep = () => {
    sweeping ??= options.games
      .expireControllers()
      .catch(() => {
        app.log.error("Controller presence cleanup failed");
      })
      .finally(() => {
        sweeping = undefined;
      });
  };
  const presenceTimer = setInterval(sweep, 2_000);
  presenceTimer.unref();
  let roomCleanup: Promise<void> | undefined;
  const sweepRooms = () => {
    roomCleanup ??= options.games
      .cleanupSharedRooms()
      .catch(() => {
        app.log.error("Shared room cleanup failed");
      })
      .finally(() => {
        roomCleanup = undefined;
      });
  };
  const roomTimer = setInterval(sweepRooms, 30_000);
  roomTimer.unref();
  app.addHook("onReady", async () => {
    sweep();
    sweepRooms();
    await Promise.all([sweeping, roomCleanup]);
  });
  app.addHook("onClose", async () => {
    clearInterval(presenceTimer);
    clearInterval(roomTimer);
    await Promise.all([sweeping, roomCleanup]);
  });
  app.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (request.method === "POST" && request.headers.origin !== options.webOrigin) {
      throw new GameRequestError("FORBIDDEN");
    }
  });
  app.setErrorHandler(handleGameError);

  async function gameRequester(request: FastifyRequest, reply: FastifyReply, gameId: string) {
    const route = await options.games.gameRouting(gameId);
    const principal = route?.isSandbox
      ? await authenticateGuestRequest(options.guests, request, reply)
      : await publicPrincipalFor(options, request, reply);
    return { principal, scope: route?.mode === "human_vs_human" ? "room" : "solo" } as const;
  }

  async function principalFor(
    request: FastifyRequest,
    reply: FastifyReply,
    access: "public" | "account" = "public",
  ): Promise<Principal> {
    const params = gameParamsSchema.safeParse(request.params);
    // The immutable server-owned marker selects Sandbox authority on shared routes.
    // It never permits guest fallback for an ordinary public game.
    if (access === "public" && params.success) {
      return (await gameRequester(request, reply, params.data.gameId)).principal;
    }
    return publicPrincipalFor(options, request, reply, access);
  }

  const aiErrors = {
    ...gameErrorResponses,
    409: aiErrorResponseSchema,
    422: aiErrorResponseSchema,
  };

  routes.post(
    "/games/:gameId/delete",
    {
      bodyLimit: 1024,
      schema: {
        params: gameParamsSchema,
        headers: accountWriteHeadersSchema,
        body: gameDeleteRequestSchema,
        querystring: emptyQuerySchema,
        response: { 200: gameHistoryDeletedResponseSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) => {
      if (request.params.gameId.toLowerCase() !== request.body.gameId.toLowerCase()) {
        throw new GameRequestError("INVALID_REQUEST");
      }
      return options.games.deleteGame(
        await principalFor(request, reply, "account"),
        request.body,
        () => request.log.error("Shared room cleanup failed"),
      );
    },
  );

  routes.post(
    "/games/history/clear",
    {
      bodyLimit: 1024,
      schema: {
        headers: accountWriteHeadersSchema,
        body: gameHistoryClearRequestSchema,
        querystring: emptyQuerySchema,
        response: { 200: gameHistoryDeletedResponseSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) =>
      options.games.clearHistory(await principalFor(request, reply, "account"), request.body, () =>
        request.log.error("Shared room cleanup failed"),
      ),
  );

  routes.get(
    "/games/history",
    {
      schema: {
        querystring: gameHistoryQuerySchema,
        response: { 200: gameHistoryResponseSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) =>
      options.games.history(await principalFor(request, reply, "account"), request.query),
  );

  routes.post(
    "/games/:gameId/controller",
    {
      schema: {
        params: gameParamsSchema,
        body: aiControllerRequestSchema,
        querystring: emptyQuerySchema,
        response: { 200: heartbeatResponseSchema, ...aiErrors },
      },
    },
    async (request, reply) => {
      if (request.params.gameId.toLowerCase() !== request.body.gameId.toLowerCase()) {
        throw new GameRequestError("INVALID_REQUEST");
      }
      const version = heartbeatVersionSchema
        .optional()
        .safeParse(request.headers[heartbeatVersionHeader]);
      if (!version.success || (version.data !== undefined && request.body.action !== "heartbeat")) {
        throw new GameRequestError("INVALID_REQUEST");
      }
      return options.games.controller(
        await principalFor(request, reply),
        request.body,
        version.data,
      );
    },
  );

  routes.post(
    "/games",
    {
      schema: {
        body: aiGameConfigurationSchema,
        querystring: emptyQuerySchema,
        response: { 201: gameDetailsSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) => {
      const game = await options.games.createAi(await principalFor(request, reply), request.body);
      return reply.code(201).send(game);
    },
  );

  routes.get(
    "/games/unfinished",
    {
      schema: {
        querystring: emptyQuerySchema,
        response: { 200: unfinishedGameDetailsSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) => options.games.unfinishedGame(await principalFor(request, reply)),
  );

  routes.get(
    "/games/:gameId/details",
    {
      schema: {
        params: gameParamsSchema,
        querystring: emptyQuerySchema,
        response: { 200: gameViewSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) => {
      const principal = await principalFor(request, reply);
      const withActions = requestsProjection(request, gameViewMediaType);
      const details = await options.games.details(
        principal,
        request.params.gameId,
        withActions ? "capabilities" : undefined,
      );
      if (withActions) reply.type(gameViewMediaType);
      return details;
    },
  );

  routes.get(
    "/games/:gameId/invocations",
    {
      schema: {
        params: gameParamsSchema,
        querystring: emptyQuerySchema,
        response: { 200: invocationResponseSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) => {
      const known = invocationRevisionSchema
        .optional()
        .safeParse(request.headers[invocationRevisionHeader]);
      if (!known.success) throw new GameRequestError("INVALID_REQUEST");
      const principal = await principalFor(request, reply);
      const { gameId } = request.params;
      if (requestsProjection(request, timedInvocationsMediaType)) {
        const { report, revision } = await options.games.pollInvocations(
          principal,
          gameId,
          known.data,
        );
        reply.header(invocationRevisionHeader, revision);
        reply.type(timedInvocationsMediaType);
        const { pauseReason, ...records } = report;
        if (pauseReason) reply.header(pauseReasonHeader, pauseReason);
        return records;
      }
      const { pauseReason, ...records } = await options.games.invocations(principal, gameId);
      if (pauseReason) reply.header(pauseReasonHeader, pauseReason);
      return {
        ...records,
        turns: records.turns.map((turn) => ({
          ...turn,
          attempts: turn.attempts.map((attempt) => {
            const legacy = { ...attempt };
            delete legacy.timing;
            return legacy;
          }),
        })),
      };
    },
  );

  routes.post(
    "/games/:gameId/ai-turn",
    {
      schema: {
        params: gameParamsSchema,
        body: aiTurnRequestSchema,
        querystring: emptyQuerySchema,
        response: { 200: gameSnapshotSchema, ...aiErrors },
      },
    },
    async (request, reply) => {
      if (request.params.gameId.toLowerCase() !== request.body.gameId.toLowerCase()) {
        throw new GameRequestError("INVALID_REQUEST");
      }
      const principal = await principalFor(request, reply);
      const scope = providerRequestScope(
        request,
        reply,
        options.turnTimeoutMs ?? AI_TURN_TIMEOUT_MS,
      );
      try {
        const { gameId, expectedVersion, commandId, controllerId, step } = request.body;
        return await options.games.aiTurn(
          principal,
          {
            gameId,
            expectedVersion,
            commandId,
            controllerId,
            ...(step === undefined ? {} : { step }),
          },
          {
            ...("apiKey" in request.body
              ? { apiKey: request.body.apiKey }
              : { credentialId: request.body.credentialId }),
            signal: scope.signal,
          },
        );
      } finally {
        if ("apiKey" in request.body) request.body.apiKey = "";
        scope.dispose();
      }
    },
  );

  routes.post(
    "/guest-session",
    {
      schema: {
        body: guestSessionRequestSchema,
        querystring: emptyQuerySchema,
        response: { 200: guestSessionResponseSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) => {
      const expected = expectedAccountSchema.safeParse(
        request.headers["x-neurochess-expected-account"],
      );
      if (!expected.success) throw new GameRequestError("INVALID_REQUEST");
      if (
        expected.data !== undefined &&
        (expected.data !== "guest" ||
          (await options.auth?.resolve(
            new Headers(request.headers.cookie ? { cookie: request.headers.cookie } : {}),
          )))
      ) {
        throw new GameRequestError("UNAUTHORIZED");
      }
      const identity = await options.guests.bootstrap(request.cookies[GUEST_COOKIE_NAME]);
      setGuestCookie(reply, identity, options.guests.ttlSeconds);
      return { status: "ready" as const };
    },
  );

  routes.post(
    "/sandbox/games",
    {
      onRequest: async () => {
        if (!options.games.sandboxEnabled) throw new GameRequestError("NOT_FOUND");
      },
      schema: {
        body: createGameRequestSchema,
        querystring: emptyQuerySchema,
        response: { 201: gameSnapshotSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) => {
      const principal = await authenticateGuestRequest(options.guests, request, reply);
      const snapshot = await options.games.createSandbox(principal);
      return reply.code(201).send(snapshot);
    },
  );

  routes.get(
    "/sandbox/games/unfinished",
    {
      onRequest: async () => {
        if (!options.games.sandboxEnabled) throw new GameRequestError("NOT_FOUND");
      },
      schema: {
        querystring: emptyQuerySchema,
        response: { 200: unfinishedGameResponseSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) =>
      options.games.unfinished(await authenticateGuestRequest(options.guests, request, reply)),
  );

  routes.post(
    "/games/:gameId/lifecycle",
    {
      schema: {
        params: gameParamsSchema,
        body: lifecycleCommandSchema,
        querystring: emptyQuerySchema,
        response: { 200: gameSnapshotSchema, ...aiErrors },
      },
    },
    async (request, reply) => {
      if (request.params.gameId.toLowerCase() !== request.body.gameId.toLowerCase()) {
        throw new GameRequestError("INVALID_REQUEST");
      }
      const { principal, scope } = await gameRequester(request, reply, request.params.gameId);
      return options.games.lifecycle(principal, request.body, scope);
    },
  );

  routes.get(
    "/games/:gameId/replay",
    {
      schema: {
        params: gameParamsSchema,
        querystring: emptyQuerySchema,
        response: { 200: gameReplayResponseSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) =>
      options.games.replay(await principalFor(request, reply), request.params.gameId),
  );

  routes.get(
    "/games/:gameId/pgn",
    {
      schema: {
        params: gameParamsSchema,
        querystring: emptyQuerySchema,
        response: { 200: gamePgnResponseSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) =>
      options.games.pgn(await principalFor(request, reply), request.params.gameId),
  );

  routes.get(
    "/games/:gameId",
    {
      schema: {
        params: gameParamsSchema,
        querystring: emptyQuerySchema,
        response: { 200: gameSnapshotSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) => {
      const principal = await principalFor(request, reply);
      return options.games.snapshot(principal, request.params.gameId);
    },
  );

  routes.post(
    "/games/:gameId/moves",
    {
      schema: {
        params: gameParamsSchema,
        body: moveCommandSchema,
        querystring: emptyQuerySchema,
        response: { 200: gameSnapshotSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) => {
      if (request.params.gameId.toLowerCase() !== request.body.gameId.toLowerCase()) {
        throw new GameRequestError("INVALID_REQUEST");
      }
      const { principal, scope } = await gameRequester(request, reply, request.params.gameId);
      return options.games.move(principal, request.body, scope);
    },
  );
}
