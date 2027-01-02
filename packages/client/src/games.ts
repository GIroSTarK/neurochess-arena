import {
  type AiControlledTurnCommand,
  aiControlledTurnCommandSchema,
  type AiControllerRequest,
  aiControllerRequestSchema,
  type AiGameConfiguration,
  aiGameConfigurationSchema,
  type AiTurnRequest,
  aiTurnRequestSchema,
  type CreatedAiGame,
  createdAiGameSchema,
  type GameInvocations,
  gamePgnResponseSchema,
  gameReplayResponseSchema,
  type GameSnapshot,
  gameSnapshotSchema,
  guestSessionResponseSchema,
  heartbeatResponseSchema,
  invocationResponseSchema,
  invocationRevisionHeader,
  invocationRevisionSchema,
  type LifecycleCommand,
  lifecycleCommandSchema,
  type ModelDiscoveryRequest,
  modelDiscoveryRequestSchema,
  type ModelDiscoveryResult,
  modelDiscoveryResultSchema,
  type MoveCommand,
  moveCommandSchema,
  type ProviderCredentialSource,
  providerCredentialSourceSchema,
} from "@neurochess/contracts";

import { ApiFailure } from "./errors.js";
import type { GameCommandApi } from "./game-command-api.js";
import { createGameRequest } from "./game-request.js";
import {
  detailsFor,
  gamePath,
  inputForGame,
  matchesConfiguration,
  pgnFor,
  replayFor,
  snapshotFor,
} from "./game-validation.js";
import { createHistory, type PublicGameApi } from "./history.js";
import { type TransportOptions, waitForVerification } from "./identity.js";

type ControllerClaim = Extract<AiControllerRequest, { action: "acquire" }>;

interface GamesApi extends GameCommandApi, PublicGameApi {
  discover(
    this: void,
    input: ModelDiscoveryRequest,
    signal: AbortSignal,
  ): Promise<ModelDiscoveryResult>;
  create(
    this: void,
    configuration: AiGameConfiguration,
    signal: AbortSignal,
  ): Promise<CreatedAiGame>;
  invocations(
    this: void,
    gameId: string,
    signal: AbortSignal,
    previous?: GameInvocations,
  ): Promise<GameInvocations>;
  controller(this: void, command: ControllerClaim, signal: AbortSignal): Promise<GameSnapshot>;
  heartbeat(
    this: void,
    current: GameSnapshot,
    controllerId: string,
    signal: AbortSignal,
  ): Promise<GameSnapshot>;
  turn(
    this: void,
    command: AiControlledTurnCommand,
    credential: ProviderCredentialSource,
    signal: AbortSignal,
  ): Promise<GameSnapshot>;
}

export function createGames(apiBaseUrl: string, options: TransportOptions): GamesApi {
  const request = createGameRequest(apiBaseUrl, options);
  // Bind each revision to the exact report without keeping private data alive.
  const revisions = new WeakMap<GameInvocations, string>();
  async function submit(
    path: "moves" | "lifecycle" | "ai-turn" | "controller",
    body: MoveCommand | LifecycleCommand | AiTurnRequest | ControllerClaim,
    signal: AbortSignal,
  ) {
    const { gameId } = body;
    const result = snapshotFor(
      await request(gamePath(gameId) + "/" + path, gameSnapshotSchema, signal, body, {
        errorContext: gameId,
        ...(path === "ai-turn" ? { timeoutMs: 190_000 } : {}),
      }),
      gameId.toLowerCase(),
    );

    if (result.version !== body.expectedVersion + (path === "controller" ? 0 : 1)) {
      throw new ApiFailure("malformed");
    }

    if ("move" in body && result.moves.at(-1)?.uci !== body.move) throw new ApiFailure("malformed");

    return result;
  }

  return {
    ...createHistory(request, options.identity.intent === "account"),
    async bootstrap(signal) {
      if (options.identity.intent === "account") {
        const scope = AbortSignal.any([signal, options.identity.signal]);
        await waitForVerification(options.identity.verify, scope, "beforeRequest");
        if (scope.aborted) throw new ApiFailure("cancelled");

        return;
      }

      await request("/guest-session", guestSessionResponseSchema, signal, {});
    },
    async snapshot(gameId, signal) {
      return snapshotFor(
        await request(gamePath(gameId), gameSnapshotSchema, signal, undefined, {
          errorContext: gameId,
        }),
        gameId.toLowerCase(),
      );
    },
    async move(command, signal) {
      return submit("moves", inputForGame(moveCommandSchema, command), signal);
    },
    async lifecycle(command, signal) {
      const body = inputForGame(lifecycleCommandSchema, command);
      const snapshot = await submit("lifecycle", body, signal);
      const states = {
        pause: "paused",
        resume: "active",
        abort: "aborted",
        resign: "completed",
      } as const;

      if (
        snapshot.state !== states[body.action] ||
        (body.action === "resign" &&
          (snapshot.terminationReason !== "human_resignation" ||
            snapshot.result !== (body.losingColor === "white" ? "0-1" : "1-0")))
      ) {
        throw new ApiFailure("malformed");
      }

      return snapshot;
    },
    async controller(command, signal) {
      const body = inputForGame(aiControllerRequestSchema, command);
      if (body.action !== "acquire") throw new ApiFailure("malformed");

      return submit("controller", body, signal);
    },
    async heartbeat(current, controllerId, signal) {
      const body = inputForGame(aiControllerRequestSchema, {
        action: "heartbeat",
        gameId: current.gameId,
        controllerId,
        knownVersion: current.version,
      });
      const result = await request(
        gamePath(current.gameId) + "/controller",
        heartbeatResponseSchema,
        signal,
        body,
        { errorContext: current.gameId },
      );

      if ("moves" in result) {
        if (result.version <= current.version) throw new ApiFailure("malformed");

        return snapshotFor(result, current.gameId);
      }

      if (
        result.gameId !== current.gameId ||
        result.version !== current.version ||
        result.state !== current.state
      ) {
        throw new ApiFailure("malformed");
      }

      return current;
    },
    async replay(gameId, signal) {
      const replay = await request(
        gamePath(gameId) + "/replay",
        gameReplayResponseSchema,
        signal,
        undefined,
        { errorContext: gameId },
      );

      return replayFor(replay, gameId.toLowerCase());
    },
    async pgn(gameId, signal) {
      const result = await request(
        gamePath(gameId) + "/pgn",
        gamePgnResponseSchema,
        signal,
        undefined,
        { errorContext: gameId },
      );

      return pgnFor(result, gameId.toLowerCase());
    },
    async discover(input, signal) {
      const body = inputForGame(modelDiscoveryRequestSchema, input);

      if (options.identity.intent === "guest" && "credentialId" in body) {
        throw new ApiFailure("local", "UNAUTHORIZED");
      }

      const result = await request("/providers/models", modelDiscoveryResultSchema, signal, body, {
        timeoutMs: 35_000,
      });

      if (result.ok && result.models.some((model) => model.provider !== body.provider)) {
        throw new ApiFailure("malformed");
      }

      return result;
    },
    async create(configuration, signal) {
      const body = inputForGame(aiGameConfigurationSchema, configuration);
      const result = detailsFor(
        await request("/games", createdAiGameSchema, signal, body, { successStatus: 201 }),
      );

      if (!matchesConfiguration(result.configuration, body)) {
        throw new ApiFailure("malformed");
      }

      return result;
    },
    async invocations(gameId, signal, previous) {
      const path = gamePath(gameId) + "/invocations";
      const known = previous?.gameId === gameId.toLowerCase() ? revisions.get(previous) : undefined;
      let revision: string | undefined;
      const result = await request(path, invocationResponseSchema, signal, undefined, {
        errorContext: gameId,
        ...(known ? { headers: { [invocationRevisionHeader]: known } } : {}),
        onHeaders(headers) {
          const token = headers.get(invocationRevisionHeader);
          if (token !== null) revision = inputForGame(invocationRevisionSchema, token);
        },
      });
      if (!revision || result.gameId !== gameId.toLowerCase()) throw new ApiFailure("malformed");

      if ("unchanged" in result) {
        if (
          !known ||
          revision !== known ||
          result.version !== previous?.version ||
          result.pauseReason !== previous.pauseReason
        ) {
          throw new ApiFailure("malformed");
        }

        return previous;
      }

      revisions.set(result, revision);

      return result;
    },
    async turn(command, credential, signal) {
      const source = inputForGame(providerCredentialSourceSchema, credential);

      if (options.identity.intent === "guest" && "credentialId" in source) {
        throw new ApiFailure("local", "UNAUTHORIZED");
      }

      const body = inputForGame(aiTurnRequestSchema, {
        ...inputForGame(aiControlledTurnCommandSchema, command),
        ...source,
      });

      return submit("ai-turn", body, signal);
    },
  };
}
