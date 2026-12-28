import type {
  AiExecutionReader,
  AiExecutionTransaction,
  CredentialReader,
  GameReader,
  GameRepository,
  GameStateReader,
  GameStateTransaction,
  GameTransaction,
  IdentityLocks,
  IdentityReader,
  IdentityTransaction,
  RoomReader,
  RunGameTransaction,
} from "@neurochess/database";

import type { Operations } from "../monitoring/operations.js";

export type MoveReader = Pick<GameStateReader, "getMoves"> & { readonly operations?: Operations };
export type RoomAccessReader = Pick<RoomReader, "hasRetainedRoomAccess" | "getRoom">;
export type GameAuthorizationReader = RoomAccessReader & Pick<GameStateReader, "getParticipants">;
export type GameRestorationReader = GameAuthorizationReader & MoveReader;

type GameLookupReader = IdentityReader & GameRestorationReader & Pick<GameStateReader, "getGame">;
type UnfinishedGameReader = Pick<
  GameStateReader,
  "findUnfinishedAccountGame" | "findUnfinishedGame"
>;
export type GameQueryReader = GameLookupReader &
  UnfinishedGameReader &
  Pick<GameReader, "getAiTurnReservation">;
export type HistoryReader = IdentityReader & Pick<GameStateReader, "findAccountHistory">;

export type InvocationRecordsReader = Pick<AiExecutionReader, "getAiTurns" | "getModelInvocations">;
export type InvocationReportReader = InvocationRecordsReader & MoveReader;
export type InvocationReader = InvocationReportReader &
  Pick<AiExecutionReader, "getInvocationRevision">;
export type InvocationQueryReader = GameLookupReader &
  InvocationReader &
  Pick<GameStateReader, "getPauseReason">;

export type SlotCheckTransaction = UnfinishedGameReader &
  GameRestorationReader &
  Pick<GameStateTransaction, "lockGame">;
export type GameCreationTransaction = IdentityTransaction &
  SlotCheckTransaction &
  Pick<GameTransaction, "insertGame" | "setAiController">;
export type HistoryDeletionTransaction = IdentityTransaction &
  Pick<
    GameTransaction,
    "lockSharedRooms" | "getGame" | "hasRetainedRoomAccess" | "lockGame" | "deleteAccountHistory"
  >;

export type CommandLockTransaction = IdentityTransaction &
  GameRestorationReader &
  Pick<GameTransaction, "lockSharedRooms" | "lockGame" | "hasCommand">;
export type CommandPreparationTransaction = CommandLockTransaction &
  Pick<AiExecutionReader, "getAiTurnReservation">;
export type CommandPersistenceTransaction = Pick<
  GameTransaction,
  | "appendCommand"
  | "appendMove"
  | "updatePosition"
  | "invalidateAiExecution"
  | "clearAiController"
  | "setRoomInvitation"
>;

export type AiWriteAuthority = Pick<AiExecutionTransaction, "getAiWriteAuthority">;
export type LifecycleTransaction = Pick<
  GameTransaction,
  "getAiController" | "clearAiController" | "getPauseReason"
>;
export type HumanCommandTransaction = CommandPreparationTransaction &
  Pick<GameStateReader, "getGameMode"> &
  LifecycleTransaction &
  CommandPersistenceTransaction &
  AiWriteAuthority;
export type ControllerTransaction = IdentityTransaction &
  GameRestorationReader &
  CommandPersistenceTransaction &
  AiWriteAuthority &
  Pick<
    GameTransaction,
    | "lockGame"
    | "getAiController"
    | "getAiTurnReservation"
    | "setAiController"
    | "renewAiController"
  >;

export type AiExecutionRecheckTransaction = CommandPreparationTransaction &
  Pick<AiExecutionTransaction, "getAiController">;
export type AiDispatchTransaction = AiExecutionRecheckTransaction & AiWriteAuthority;
export type AiReservationTransaction = AiExecutionRecheckTransaction &
  Pick<AiExecutionTransaction, "reserveAiTurn" | "getOrCreateAiTurn">;
export type AiOutcomeTransaction = CommandPersistenceTransaction &
  Pick<
    AiExecutionTransaction,
    "finishModelInvocation" | "incrementAiInvalidCount" | "linkAiTurnMove"
  >;
export type AiRecoveryTransaction = IdentityLocks &
  Pick<GameTransaction, "lockGame" | "finishModelInvocation" | "blockAiTurn">;
export type AiTurnTransaction = AiReservationTransaction &
  CredentialReader &
  AiWriteAuthority &
  Pick<AiExecutionTransaction, "beginModelInvocation"> &
  AiOutcomeTransaction &
  AiRecoveryTransaction;

export interface GameServiceRepository extends Pick<
  GameRepository,
  "expiredAiControllers" | "cleanupSharedRooms"
> {
  read: RunGameTransaction<GameQueryReader & HistoryReader & InvocationQueryReader>;
  write: RunGameTransaction<
    GameCreationTransaction &
      HumanCommandTransaction &
      AiTurnTransaction &
      ControllerTransaction &
      HistoryDeletionTransaction
  >;
}
