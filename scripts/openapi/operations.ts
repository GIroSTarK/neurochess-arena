import type { httpRouteErrors } from "@neurochess/contracts";
import type { OpenAPIV3_1 as OpenAPI } from "openapi-types";

import { AUTH_COOKIE_PREFIX } from "../../apps/api/src/auth/constants.js";
import { GUEST_COOKIE_NAME } from "../../apps/api/src/guests/service.js";

function cookie(name: string, description: string) {
  return { type: "apiKey", in: "cookie", name, description } as const;
}

export const securitySchemes = {
  account: cookie(`__Secure-${AUTH_COOKIE_PREFIX}.session_token`, "Signed-in account session."),
  guest: cookie(GUEST_COOKIE_NAME, "Guest session established by bootstrapGuest."),
  oauthState: cookie(
    `__Secure-${AUTH_COOKIE_PREFIX}.state`,
    "Original browser state from startOAuth.",
  ),
};

export const security = {
  anonymous: [],
  bootstrap: [{}, { guest: [] }],
  session: [{}, { account: [] }],
  oauth: [{ oauthState: [] }],
  account: [{ account: [] }],
  player: [{ account: [] }, { guest: [] }],
  accountPlayer: [{ account: [] }],
} satisfies Record<string, OpenAPI.SecurityRequirementObject[]>;

// Each addition to the shared error inventory needs an explicit client exposure decision.
export const operations = {
  "GET /health": null,
  "GET /ready": null,
  "GET /internal/operations": null,
  "GET /rooms/realtime": null,
  "POST /sandbox/games": null,
  "GET /sandbox/games/unfinished": null,
  "GET /api/auth/get-session": ["getSession", "session"],
  "POST /api/auth/sign-out": ["signOut", "session"],
  "POST /api/auth/delete-account": ["deleteAccount", "account"],
  "POST /api/auth/sign-up/email": ["registerEmail", "anonymous"],
  "POST /api/auth/send-verification-email": ["resendVerification", "anonymous"],
  "GET /api/auth/verify-email": ["verifyEmail", "anonymous"],
  "POST /api/auth/sign-in/email": ["signInEmail", "anonymous"],
  "POST /api/auth/request-password-reset": ["requestPasswordReset", "anonymous"],
  "POST /api/auth/reset-password": ["resetPassword", "anonymous"],
  "POST /api/auth/sign-in/social": ["startOAuth", "anonymous"],
  "GET /api/auth/callback/google": ["googleCallback", "oauth"],
  "GET /api/auth/callback/github": ["githubCallback", "oauth"],
  "GET /profile": ["getProfile", "account"],
  "POST /profile": ["updateProfile", "account"],
  "POST /profile/onboarding": ["completeOnboarding", "account"],
  "GET /credentials": ["listCredentials", "account"],
  "POST /credentials": ["saveCredential", "account"],
  "POST /credentials/revoke": ["revokeCredential", "account"],
  "POST /credentials/clear": ["clearCredentials", "account"],
  "POST /guest-session": ["bootstrapGuest", "bootstrap"],
  "POST /providers/models": ["discoverModels", "player"],
  "POST /games": ["createGame", "player"],
  "GET /games/unfinished": ["getUnfinishedGame", "player"],
  "GET /games/history": ["getHistory", "accountPlayer"],
  "POST /games/history/clear": ["clearHistory", "accountPlayer"],
  "POST /games/:gameId/delete": ["deleteGame", "accountPlayer"],
  "GET /games/:gameId": ["getGame", "player"],
  "GET /games/:gameId/details": ["getGameDetails", "player"],
  "GET /games/:gameId/invocations": ["getInvocations", "player"],
  "GET /games/:gameId/replay": ["getReplay", "player"],
  "GET /games/:gameId/pgn": ["getPgn", "player"],
  "GET /games/:gameId/analysis": ["getAnalysis", "accountPlayer"],
  "POST /games/:gameId/analysis": ["saveAnalysis", "accountPlayer"],
  "POST /games/:gameId/moves": ["playMove", "player"],
  "POST /games/:gameId/lifecycle": ["changeGameLifecycle", "player"],
  "POST /games/:gameId/controller": ["controlGame", "player"],
  "POST /games/:gameId/ai-turn": ["requestAiTurn", "player"],
  "POST /rooms/creation-operation": ["issueRoomCreationOperation", "accountPlayer"],
  "POST /rooms": ["createRoom", "accountPlayer"],
  "POST /rooms/invitations/resolve": ["resolveInvitation", "anonymous"],
  "POST /rooms/join": ["joinRoom", "player"],
  "GET /rooms/:gameId": ["getRoom", "player"],
  "POST /rooms/:gameId/invitation": ["manageInvitation", "player"],
} as const satisfies Record<
  keyof typeof httpRouteErrors,
  readonly [string, keyof typeof security] | null
>;

export type RouteKey = keyof typeof operations;
export type Access = NonNullable<(typeof operations)[RouteKey]>[1];
