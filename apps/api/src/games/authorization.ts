import type { ChessColor } from "@neurochess/chess";
import type { StoredGame, StoredParticipant } from "@neurochess/database";

import { type GameIdentity, isGuestPrincipal } from "../identity/principal.js";

import { GameIntegrityError, GameRequestError } from "./errors.js";

export function authorizeGameRead(
  principal: GameIdentity,
  game: StoredGame,
  participants: readonly StoredParticipant[],
  retainedRoomAccess = false,
): void {
  if (
    game.mode === "human_vs_human" &&
    (game.state === "completed" || game.state === "aborted") &&
    principal.kind === "account" &&
    !retainedRoomAccess
  ) {
    throw new GameRequestError("NOT_FOUND");
  }

  const allowed =
    ownsGame(principal, game) ||
    (game.mode === "human_vs_human" && participants.some((seat) => occupiesSeat(principal, seat)));
  if (!allowed) throw new GameRequestError("NOT_FOUND");
}

export function authorizeHumanSeat(
  principal: GameIdentity,
  game: StoredGame,
  participants: readonly StoredParticipant[],
  turn: ChessColor,
): void {
  authorizeGameRead(principal, game, participants);
  const seat = participants.find((participant) => participant.color === turn);

  if (!seat || !controlsHumanSeat(principal, seat)) {
    throw new GameRequestError("FORBIDDEN");
  }
}

export function controlsHumanSeat(principal: GameIdentity, seat: StoredParticipant): boolean {
  return seat.seatType === "human" && occupiesSeat(principal, seat);
}

export function authorizeGameControl(principal: GameIdentity, game: StoredGame): void {
  if (!ownsGame(principal, game)) {
    throw new GameRequestError("FORBIDDEN");
  }
}

export function ownerOf(
  game: Pick<StoredGame, "ownerUserId" | "ownerGuestSessionId">,
): GameIdentity {
  if (game.ownerGuestSessionId && !game.ownerUserId) {
    return { kind: "guest", guestSessionId: game.ownerGuestSessionId };
  }

  if (game.ownerUserId && !game.ownerGuestSessionId) {
    return { kind: "account", userId: game.ownerUserId };
  }

  throw new GameIntegrityError();
}

export function ownsGame(principal: GameIdentity, game: StoredGame): boolean {
  return isGuestPrincipal(principal)
    ? game.ownerGuestSessionId === principal.guestSessionId
    : game.ownerUserId === principal.userId;
}

export function occupiesSeat(principal: GameIdentity, seat: StoredParticipant): boolean {
  return isGuestPrincipal(principal)
    ? seat.guestSessionId === principal.guestSessionId
    : seat.userId === principal.userId;
}
