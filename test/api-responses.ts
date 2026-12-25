// Synthetic wire examples shared by Fastify, schema and client tests. Keep these
// independent of the serializers so a coordinated change cannot silently rewrite them.
export const initialGame = {
  gameId: "11111111-1111-4111-8111-111111111111",
  version: 0,
  state: "active",
  result: "*",
  terminationReason: null,
  fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  pgn: '[Event "?"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "?"]\n[Black "?"]\n[Result "*"]\n *',
  turn: "white",
  inCheck: false,
  legalMoves: [
    "a2a3",
    "a2a4",
    "b1a3",
    "b1c3",
    "b2b3",
    "b2b4",
    "c2c3",
    "c2c4",
    "d2d3",
    "d2d4",
    "e2e3",
    "e2e4",
    "f2f3",
    "f2f4",
    "g1f3",
    "g1h3",
    "g2g3",
    "g2g4",
    "h2h3",
    "h2h4",
  ],
  moves: [],
};

export const pausedGame = { ...initialGame, state: "paused", version: 1, legalMoves: [] };
export const activeAiCapabilities = {
  canMove: false,
  canPause: true,
  canResume: false,
  canStep: false,
  canRequestAiTurn: true,
  canAbort: true,
  canResign: false,
  aiTurnInProgress: false,
  requiresRecovery: false,
};
export const quotaFailure = { ok: false, error: { code: "provider_quota" } } as const;
export const quotaTelemetry = {
  gameId: initialGame.gameId,
  version: 1,
  pauseReason: "provider_error",
  turns: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      ply: 1,
      color: "white",
      invalidOutputCount: 0,
      acceptedMovePly: null,
      attempts: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          attemptNumber: 1,
          commandId: "44444444-4444-4444-8444-444444444444",
          expectedVersion: 0,
          provider: "openai",
          modelId: "fixture-white",
          effectiveParameters: { temperature: 0 },
          outcome: "provider_error",
          error: quotaFailure.error,
          durationMs: 7,
          timing: { catalogMs: null, inferenceMs: null, turnElapsedMs: 7 },
          usage: null,
          billing: null,
          cost: { status: "unavailable", reason: "model_price_unknown" },
          commentary: null,
        },
      ],
    },
  ],
};

const requestId = "req-1";
export const failures = {
  unauthorized: { code: "UNAUTHORIZED", message: "A valid session is required.", requestId },
  forbidden: { code: "FORBIDDEN", message: "This action is not allowed.", requestId },
  missing: { code: "NOT_FOUND", message: "The requested resource was not found.", requestId },
  conflict: {
    code: "GAME_CONFLICT",
    message: "The game has changed. Use the current snapshot.",
    requestId,
    currentSnapshot: pausedGame,
  },
  controller: { code: "AI_CONTROLLER_LOST", requestId },
  illegal: {
    code: "ILLEGAL_MOVE",
    message: "The move is not legal in the current position.",
    requestId,
  },
  limited: {
    code: "RATE_LIMITED",
    message: "Too many requests. Wait before trying again.",
    requestId,
  },
};

export const guestFrame = {
  protocol: 1,
  type: "snapshot",
  room: {
    snapshot: { ...initialGame, version: 1 },
    ownerColor: "white",
    state: "joined",
    invitationAvailable: false,
    players: { white: { kind: "account", username: "FixtureOwner" }, black: { kind: "guest" } },
    viewer: { color: "black", isOwner: false },
    capabilities: { canMove: false, canResign: true, canClose: false, canManageInvitation: false },
  },
};
