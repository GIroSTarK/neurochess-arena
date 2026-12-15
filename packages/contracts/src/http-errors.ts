import type { z } from "zod";

import type { aiErrorResponseSchema } from "./ai-http.js";
import type { analysisObsoleteResponseSchema } from "./analysis.js";
import type { authErrorResponseSchema } from "./auth.js";
import type { credentialErrorResponseSchema } from "./credential.js";
import type { profileErrorResponseSchema } from "./profile.js";
import type { roomErrorResponseSchema } from "./room.js";
import type { rateLimitResponseSchema } from "./system.js";

// The specialized v1 envelopes retain their exact message and snapshot requirements.
export type HttpErrorResponse = z.infer<
  | typeof aiErrorResponseSchema
  | typeof analysisObsoleteResponseSchema
  | typeof authErrorResponseSchema
  | typeof credentialErrorResponseSchema
  | typeof profileErrorResponseSchema
  | typeof roomErrorResponseSchema
  | typeof rateLimitResponseSchema
>;

type HttpErrorCode =
  Exclude<HttpErrorResponse["code"], `AUTH_OAUTH_${string}`> | "AUTH_OAUTH_FAILED";

export const httpErrorStatus = {
  INVALID_REQUEST: 400,
  INVALID_UCI: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  PROFILE_REQUIRED: 403,
  NOT_FOUND: 404,
  GAME_CONFLICT: 409,
  INVALID_GAME_STATE: 409,
  ILLEGAL_MOVE: 422,
  INTERNAL_SERVER_ERROR: 500,
  AI_TURN_IN_PROGRESS: 409,
  AI_TURN_RECOVERY_REQUIRED: 409,
  AI_TURN_CANCELLED: 409,
  AI_ADAPTER_UNAVAILABLE: 409,
  AI_CONTROLLER_LOST: 409,
  AI_CONTROLLER_BUSY: 409,
  AI_PARAMETERS_INVALID: 422,
  profile_obsolete: 409,
  ROOM_OPERATION_UNAVAILABLE: 409,
  ROOM_OPERATION_CONFLICT: 409,
  ROOM_UNAVAILABLE: 409,
  ROOM_SELF_JOIN: 409,
  ROOM_ACCOUNT_UNVERIFIED: 403,
  RATE_LIMITED: 429,
  PROFILE_INVALID_REQUEST: 400,
  PROFILE_UNAUTHORIZED: 401,
  PROFILE_FORBIDDEN: 403,
  PROFILE_USERNAME_TAKEN: 409,
  PROFILE_UNAVAILABLE: 503,
  CREDENTIAL_INVALID_REQUEST: 400,
  CREDENTIAL_UNAUTHORIZED: 401,
  CREDENTIAL_FORBIDDEN: 403,
  CREDENTIAL_CONFLICT: 409,
  CREDENTIAL_LIMIT_REACHED: 409,
  CREDENTIAL_UNAVAILABLE: 503,
  AUTH_INVALID_REQUEST: 400,
  AUTH_INVALID_TOKEN: 400,
  AUTH_UNAUTHORIZED: 401,
  AUTH_INVALID_CREDENTIALS: 401,
  AUTH_FORBIDDEN: 403,
  AUTH_REAUTH_REQUIRED: 403,
  AUTH_EMAIL_NOT_VERIFIED: 403,
  AUTH_NOT_FOUND: 404,
  AUTH_RATE_LIMITED: 429,
  AUTH_UNAVAILABLE: 500,
  AUTH_OAUTH_FAILED: 503,
} as const satisfies Record<HttpErrorCode, number>;

function matchesHttpErrorStatus(code: HttpErrorResponse["code"], status: number) {
  // The auth bridge preserves library status codes for these two fallback categories.
  if (code === "AUTH_INVALID_TOKEN") return status === 400 || status === 401;
  if (code === "AUTH_UNAVAILABLE") return status >= 500 && status <= 599;
  if (code === "AUTH_INVALID_REQUEST") {
    return status >= 400 && status <= 499 && ![401, 403, 404, 429].includes(status);
  }
  return Object.hasOwn(httpErrorStatus, code) && httpErrorStatus[code as HttpErrorCode] === status;
}

const game = [
  "INVALID_REQUEST",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "PROFILE_REQUIRED",
  "INTERNAL_SERVER_ERROR",
] as const;
const stored = [...game, "NOT_FOUND"] as const;
const command = [...stored, "GAME_CONFLICT", "INVALID_GAME_STATE"] as const;
const turn = [
  ...command,
  "AI_CONTROLLER_LOST",
  "AI_TURN_IN_PROGRESS",
  "AI_TURN_RECOVERY_REQUIRED",
] as const;
const room = [...game, "ROOM_ACCOUNT_UNVERIFIED"] as const;
const profile = [
  "PROFILE_INVALID_REQUEST",
  "PROFILE_UNAUTHORIZED",
  "PROFILE_FORBIDDEN",
  "PROFILE_UNAVAILABLE",
] as const;
const credentials = [
  "CREDENTIAL_INVALID_REQUEST",
  "CREDENTIAL_UNAUTHORIZED",
  "CREDENTIAL_FORBIDDEN",
  "CREDENTIAL_UNAVAILABLE",
] as const;
const auth = [
  "AUTH_INVALID_REQUEST",
  "AUTH_UNAUTHORIZED",
  "AUTH_FORBIDDEN",
  "AUTH_NOT_FOUND",
  "AUTH_RATE_LIMITED",
  "AUTH_UNAVAILABLE",
] as const;
const sandbox = [
  "INVALID_REQUEST",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "INTERNAL_SERVER_ERROR",
] as const;

// The proxy and rate limiter can reject requests before any handler, including upgrades.
export const httpRouteErrors = {
  "GET /health": [],
  "GET /ready": [],
  "GET /internal/operations": [],
  "GET /rooms/realtime": [],
  "GET /api/auth/get-session": auth,
  "POST /api/auth/sign-out": auth,
  "POST /api/auth/delete-account": [...auth, "AUTH_REAUTH_REQUIRED"],
  "POST /api/auth/sign-up/email": auth,
  "POST /api/auth/send-verification-email": auth,
  "GET /api/auth/verify-email": [...auth, "AUTH_INVALID_TOKEN"],
  "POST /api/auth/sign-in/email": [...auth, "AUTH_INVALID_CREDENTIALS", "AUTH_EMAIL_NOT_VERIFIED"],
  "POST /api/auth/request-password-reset": auth,
  "POST /api/auth/reset-password": [...auth, "AUTH_INVALID_TOKEN"],
  "POST /api/auth/sign-in/social": [...auth, "AUTH_OAUTH_FAILED"],
  "GET /api/auth/callback/google": auth,
  "GET /api/auth/callback/github": auth,
  "GET /profile": profile,
  "POST /profile": [...profile, "PROFILE_USERNAME_TAKEN"],
  "POST /profile/onboarding": [...profile, "PROFILE_USERNAME_TAKEN"],
  "GET /credentials": credentials,
  "POST /credentials": [...credentials, "CREDENTIAL_CONFLICT", "CREDENTIAL_LIMIT_REACHED"],
  "POST /credentials/revoke": credentials,
  "POST /credentials/clear": credentials,
  "POST /guest-session": ["INVALID_REQUEST", "UNAUTHORIZED", "FORBIDDEN", "INTERNAL_SERVER_ERROR"],
  "POST /sandbox/games": [...sandbox, "GAME_CONFLICT"],
  "GET /sandbox/games/unfinished": sandbox,
  "POST /providers/models": game,
  "POST /games": [...game, "GAME_CONFLICT"],
  "GET /games/unfinished": game,
  "GET /games/history": game,
  "POST /games/history/clear": game,
  "POST /games/:gameId/delete": [...stored, "INVALID_GAME_STATE"],
  "GET /games/:gameId": stored,
  "GET /games/:gameId/details": stored,
  "GET /games/:gameId/invocations": stored,
  "GET /games/:gameId/replay": [...stored, "INVALID_GAME_STATE"],
  "GET /games/:gameId/pgn": [...stored, "INVALID_GAME_STATE"],
  "GET /games/:gameId/analysis": stored,
  "POST /games/:gameId/analysis": [...stored, "profile_obsolete"],
  "POST /games/:gameId/moves": [...command, "INVALID_UCI", "ILLEGAL_MOVE"],
  "POST /games/:gameId/lifecycle": turn,
  "POST /games/:gameId/controller": [
    ...stored,
    "GAME_CONFLICT",
    "AI_CONTROLLER_LOST",
    "AI_CONTROLLER_BUSY",
    "AI_TURN_RECOVERY_REQUIRED",
  ],
  "POST /games/:gameId/ai-turn": [
    ...turn,
    "AI_ADAPTER_UNAVAILABLE",
    "AI_TURN_CANCELLED",
    "AI_PARAMETERS_INVALID",
  ],
  "POST /rooms/creation-operation": room,
  "POST /rooms": [
    ...room,
    "GAME_CONFLICT",
    "ROOM_OPERATION_CONFLICT",
    "ROOM_OPERATION_UNAVAILABLE",
  ],
  "POST /rooms/invitations/resolve": ["INVALID_REQUEST", "FORBIDDEN", "INTERNAL_SERVER_ERROR"],
  "POST /rooms/join": [...room, "NOT_FOUND", "GAME_CONFLICT", "ROOM_SELF_JOIN", "ROOM_UNAVAILABLE"],
  "GET /rooms/:gameId": [...room, "NOT_FOUND"],
  "POST /rooms/:gameId/invitation": [...room, "NOT_FOUND", "GAME_CONFLICT", "INVALID_GAME_STATE"],
} satisfies Record<string, readonly HttpErrorCode[]>;

export function matchesHttpError(
  method: string,
  pathname: string,
  status: number,
  code: HttpErrorResponse["code"],
) {
  if (!matchesHttpErrorStatus(code, status)) return false;
  if (code === "RATE_LIMITED" || code === "INVALID_REQUEST") return true;
  const path = pathname.replace(/^\/(games|rooms)\/[0-9a-f-]{36}(?=\/|$)/i, "/$1/:gameId");
  const route = `${method} ${path}`;
  return (
    Object.hasOwn(httpRouteErrors, route) &&
    httpRouteErrors[route as keyof typeof httpRouteErrors].some((candidate) => candidate === code)
  );
}
