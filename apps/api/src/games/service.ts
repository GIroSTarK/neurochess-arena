import type {
  CreatedAiGame,
  GameHistoryDeletedResponse,
  GameHistoryQuery,
  GameHistoryResponse,
  GamePgnResponse,
  GameReplayResponse,
  GameSnapshot,
  GameView,
  HeartbeatResponse,
  LifecycleCommand,
  MoveCommand,
  UnfinishedGameDetails,
} from "@neurochess/contracts";

import type { CredentialCipher } from "../credentials/crypto.js";
import {
  createProviderCredentialAccess,
  type ProviderOperationAccess,
} from "../credentials/provider-access.js";
import type { Principal } from "../identity/principal.js";
import type { Operations } from "../monitoring/operations.js";
import type { AiAdapters } from "../providers/adapter.js";
import type { RoomEvents } from "../realtime/room-events.js";

import { createAiTurnExecutor } from "./ai-turn.js";
import { CONTROLLER_LEASE_MS } from "./controller-presence.js";
import { createControllerService } from "./controller-service.js";
import { createGameFactory } from "./creation.js";
import { createHistoryReader } from "./history.js";
import { createHistoryDeletion } from "./history-deletion.js";
import { createHumanCommands } from "./human-commands.js";
import { createInvocationReader } from "./invocations.js";
import { createGameQueries } from "./queries.js";
import { createReplayReader } from "./replay.js";
import type { AiDispatchTransaction, GameServiceRepository } from "./transactions.js";

export interface GameService extends ReturnType<typeof createInvocationReader> {
  cleanupSharedRooms(): Promise<void>;
  deleteGame(
    principal: Principal,
    input: unknown,
    onCleanupFailure?: () => void,
  ): Promise<GameHistoryDeletedResponse>;
  clearHistory(
    principal: Principal,
    input: unknown,
    onCleanupFailure?: () => void,
  ): Promise<GameHistoryDeletedResponse>;
  history(principal: Principal, query: GameHistoryQuery): Promise<GameHistoryResponse>;
  controller(principal: Principal, input: unknown): Promise<HeartbeatResponse>;
  expireControllers(): Promise<void>;
  createAi(principal: Principal, configuration: unknown): Promise<CreatedAiGame>;
  details(principal: Principal, gameId: string): Promise<GameView>;
  unfinishedGame(principal: Principal): Promise<UnfinishedGameDetails>;
  snapshot(principal: Principal, gameId: string): Promise<GameSnapshot>;
  move(principal: Principal, command: MoveCommand): Promise<GameSnapshot>;
  aiTurn(
    principal: Principal,
    command: unknown,
    access: ProviderOperationAccess,
  ): Promise<GameSnapshot>;
  lifecycle(principal: Principal, command: LifecycleCommand): Promise<GameSnapshot>;
  replay(principal: Principal, gameId: string): Promise<GameReplayResponse>;
  pgn(principal: Principal, gameId: string): Promise<GamePgnResponse>;
}

export function createGameService(
  repository: GameServiceRepository,
  options: {
    readonly aiAdapters?: AiAdapters;
    readonly controllerLeaseMs?: number;
    readonly credentialCipher?: Pick<CredentialCipher, "decrypt">;
    readonly roomEvents?: RoomEvents;
    readonly operations?: Operations;
  } = {},
): GameService {
  const controllerLeaseMs = options.controllerLeaseMs ?? CONTROLLER_LEASE_MS;
  const queries = createGameQueries(repository);

  return {
    ...createGameFactory(repository, controllerLeaseMs),
    ...queries,
    ...createReplayReader(queries.snapshot),
    ...createInvocationReader(repository),
    ...createHumanCommands(repository, options.roomEvents),
    aiTurn: createAiTurnExecutor({
      repository,
      adapters: options.aiAdapters ?? {},
      useCredential: createProviderCredentialAccess<AiDispatchTransaction>(
        repository,
        options.credentialCipher,
      ),
      operations: options.operations,
    }),
    ...createControllerService(repository, {
      controllerLeaseMs,
      operations: options.operations,
    }),
    history: createHistoryReader(repository),
    ...createHistoryDeletion(repository, options.roomEvents),
    cleanupSharedRooms: () => repository.cleanupSharedRooms(),
  };
}
