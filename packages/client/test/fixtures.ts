import { guestFrame, initialGame } from "../../../test/api-responses.js";
import { type ClientOptions, createClient } from "../src/index.js";

export const GAME_ID = "30c898bd-d430-4c9e-bd9e-1f44bd7a8fab";
export const OTHER_GAME_ID = "b766c6d2-8129-4309-9d8f-fc9607849901";
export const ACCOUNT = "1927fffc-81fa-40a2-ae6e-154d2867c05b";
export const INVITATION = "A".repeat(43);

export function testClient(options: Partial<ClientOptions> = {}) {
  return createClient({
    origin: "https://api.example.test",
    signal: new AbortController().signal,
    expectedIdentity: "guest",
    ...options,
  });
}

export const initial = { ...initialGame, gameId: GAME_ID };
const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
export const afterE4 = {
  ...initial,
  fen,
  turn: "black",
  version: 1,
  moves: [{ ply: 1, uci: "e2e4", san: "e4", fen }],
  legalMoves: ["e7e5"],
  pgn: "1. e4 *",
};
export const joined = { ...guestFrame.room, snapshot: { ...initial, version: 1 } };

export function waitingRoom(ownerColor: "white" | "black" = "white") {
  return {
    snapshot: { ...initial, state: "paused", legalMoves: [] },
    ownerColor,
    state: "waiting",
    invitationAvailable: true,
    players: {
      white:
        ownerColor === "white"
          ? { kind: "account", username: "RoomPlayer" }
          : { kind: "unassigned" },
      black:
        ownerColor === "black"
          ? { kind: "account", username: "RoomPlayer" }
          : { kind: "unassigned" },
    },
    viewer: { color: ownerColor, isOwner: true },
    capabilities: { canMove: false, canResign: false, canClose: true, canManageInvitation: true },
  };
}
