export { createClient, type ClientOptions, type NeurochessClient } from "./client.js";
export { AnalysisProfileObsolete } from "./analysis.js";
export { AccountFailure, type AccountErrorCode } from "./auth.js";
export { CredentialFailure } from "./credentials.js";
export {
  ApiFailure,
  type ApiFailureKind,
  IdentityVerificationFailure,
  RequestFailure,
  RequestRateLimitFailure,
  RoomFailure,
} from "./errors.js";
export type { GameCommandApi } from "./game-command-api.js";
export { AiRequestFailure } from "./game-request.js";
export type { VerifyIdentity } from "./identity.js";
export { type RoomHandlers, type RoomSocket } from "./transport/websocket.js";
