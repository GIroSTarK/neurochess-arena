// Adapters for the existing web API surface and the development Sandbox.
export { createHttpRequest, type HttpFailureKind, validated } from "./transport/http.js";
export {
  ApiFailure,
  type ApiFailureKind,
  IdentityVerificationFailure,
  RequestFailure,
  RequestRateLimitFailure,
  type ResponseMetadata,
  RoomFailure,
} from "./errors.js";
export { type PublicIdentity } from "./identity.js";
export { type GameCommandApi } from "./game-command-api.js";
export { pgnFor, replayFor, snapshotFor } from "./game-validation.js";
export {
  createGames as createAiApi,
  createGames as createPublicGameApi,
  type AiApi,
} from "./games.js";
export { AiRequestFailure } from "./game-request.js";
export {
  accountError,
  type AccountErrorCode,
  AccountFailure,
  createAuthApi,
  type AuthApi,
} from "./auth.js";
export {
  createCredentialApi,
  CredentialFailure,
  credentialError,
  type CredentialApi,
} from "./credentials.js";
export { createAnalysisApi, type AnalysisApi, AnalysisProfileObsolete } from "./analysis.js";
export { type PublicGameApi } from "./history.js";
export { createRoomApi, type RoomApi } from "./rooms.js";
export { createRoomGameApi, type RoomGameApi } from "./room-game.js";
export { createRoomRealtime, type RoomRealtime } from "./transport/websocket.js";
export * from "./position.js";
