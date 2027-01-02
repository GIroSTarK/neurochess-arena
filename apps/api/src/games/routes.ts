import {
  accountWriteHeadersSchema,
  aiControllerRequestSchema,
  aiErrorResponseSchema,
  aiGameConfigurationSchema,
  aiTurnRequestSchema,
  createdAiGameSchema,
  emptyQuerySchema,
  expectedAccountSchema,
  gameDeleteRequestSchema,
  gameHistoryClearRequestSchema,
  gameHistoryDeletedResponseSchema,
  gameHistoryQuerySchema,
  gameHistoryResponseSchema,
  gameParamsSchema,
  gamePgnResponseSchema,
  gameReplayResponseSchema,
  gameSnapshotSchema,
  gameViewSchema,
  guestSessionRequestSchema,
  guestSessionResponseSchema,
  heartbeatResponseSchema,
  invocationResponseSchema,
  invocationRevisionHeader,
  invocationRevisionSchema,
  lifecycleCommandSchema,
  moveCommandSchema,
  unfinishedGameDetailsSchema,
} from "@neurochess/contracts";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import type { AccountAuth } from "../auth/service.js";
import { setGuestCookie } from "../guests/http.js";
import { GUEST_COOKIE_NAME, type GuestService } from "../guests/service.js";
import { publicPrincipalFor } from "../identity/http.js";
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

export async function registerGameRoutes(
  app: FastifyInstance,
  options: GameApiOptions,
): Promise<void> {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  app.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", "no-store");

    if (request.method === "POST" && request.headers.origin !== options.webOrigin) {
      throw new GameRequestError("FORBIDDEN");
    }
  });
  app.setErrorHandler(handleGameError);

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
        await publicPrincipalFor(options, request, reply, "account"),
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
      options.games.clearHistory(
        await publicPrincipalFor(options, request, reply, "account"),
        request.body,
        () => request.log.error("Shared room cleanup failed"),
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
      options.games.history(
        await publicPrincipalFor(options, request, reply, "account"),
        request.query,
      ),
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

      return options.games.controller(
        await publicPrincipalFor(options, request, reply),
        request.body,
      );
    },
  );

  routes.post(
    "/games",
    {
      schema: {
        body: aiGameConfigurationSchema,
        querystring: emptyQuerySchema,
        response: { 201: createdAiGameSchema, ...gameErrorResponses },
      },
    },
    async (request, reply) => {
      const game = await options.games.createAi(
        await publicPrincipalFor(options, request, reply),
        request.body,
      );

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
    async (request, reply) =>
      options.games.unfinishedGame(await publicPrincipalFor(options, request, reply)),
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
    async (request, reply) =>
      options.games.details(
        await publicPrincipalFor(options, request, reply),
        request.params.gameId,
      ),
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
      const principal = await publicPrincipalFor(options, request, reply);
      const { report, revision } = await options.games.pollInvocations(
        principal,
        request.params.gameId,
        known.data,
      );
      reply.header(invocationRevisionHeader, revision);

      return report;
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

      const principal = await publicPrincipalFor(options, request, reply);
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
              : {
                  credentialId: request.body.credentialId,
                  credentialGeneration: request.body.credentialGeneration,
                }),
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

      const principal = await publicPrincipalFor(options, request, reply);

      return options.games.lifecycle(principal, request.body);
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
      options.games.replay(
        await publicPrincipalFor(options, request, reply),
        request.params.gameId,
      ),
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
      options.games.pgn(await publicPrincipalFor(options, request, reply), request.params.gameId),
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
      const principal = await publicPrincipalFor(options, request, reply);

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

      const principal = await publicPrincipalFor(options, request, reply);

      return options.games.move(principal, request.body);
    },
  );
}
