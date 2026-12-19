export { createDatabase, type DatabaseConnection } from "./client.js";
export { parseDatabaseUrl } from "./database-url.js";
export { runMigrations } from "./migrations.js";
export { rooms, roomCreationOperations } from "./schema/rooms.js";
export { roomHistoryAccess } from "./schema/shared-history.js";
export {
  cleanupSharedRooms,
  lockSharedRooms,
  type AbortSharedGame,
} from "./shared-history-repository.js";
export type {
  RoomReader,
  RoomTransaction,
  StoredRoom,
  StoredRoomCreationOperation,
} from "./room-repository.js";
export { profiles } from "./schema/profiles.js";
export {
  createProfileRepository,
  UsernameTakenError,
  type ProfileRepository,
  type StoredProfile,
} from "./profile-repository.js";
export {
  games,
  gameSlots,
  gameParticipants,
  guestSessions,
  moves,
  gameCommands,
  aiTurnReservations,
  aiControllers,
  aiTurns,
  modelInvocations,
  type StoredAiParameters,
} from "./schema/index.js";
export {
  createGameRepository,
  type AiControllerCursor,
  type ExpiredAiController,
  type GameRepository,
  type GameReader,
  type GameTransaction,
  type RunGameTransaction,
  type StoredGuestSession,
  type StoredGame,
  type StoredParticipant,
  type StoredMove,
  type NewGame,
  type NewParticipant,
  type NewMove,
  type NewGameCommand,
  type NewAiTurnReservation,
  type StoredAiTurnReservation,
  type StoredAiTurn,
  type StoredModelInvocation,
  type NewModelInvocation,
  type InvocationResult,
  type GamePositionUpdate,
  type GameSlotReservation,
} from "./game-repository.js";
export {
  createAuthDatabaseAdapter,
  pruneAuthRateLimits,
  withAuthUserLock,
  AuthAccountUnavailableError,
  AccountDeletionSessionError,
  type AuthAccountActions,
} from "./auth-adapter.js";
export {
  user as authUsers,
  account as authAccounts,
  session as authSessions,
  verification as authVerifications,
  rateLimit as authRateLimits,
} from "./schema/auth.js";
export { providerCredentials } from "./schema/credentials.js";
export {
  createCredentialRepository,
  type CredentialRepository,
  type NewCredential,
  type StoredCredentialMetadata,
} from "./credential-repository.js";
export { gameAnalysisSamples } from "./schema/analysis.js";
export { reconcileRestoredDatabase } from "./recovery-repository.js";
export type {
  AnalysisReader,
  AnalysisTransaction,
  StoredAnalysisRecord,
  NewAnalysisRecord,
} from "./analysis-repository.js";
export type { IdentityLocks, IdentityReader, IdentityTransaction } from "./identity-repository.js";
export type { GameStateReader, GameStateTransaction } from "./game-state-repository.js";
export type {
  AiExecutionReader,
  AiExecutionTransaction,
  AiWriteLease,
} from "./ai-execution-repository.js";
export type { CredentialReader, StoredCredentialEnvelope } from "./credential-access-repository.js";
