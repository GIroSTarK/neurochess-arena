import {
  type AiGameConfiguration,
  aiParametersSchema,
  type GameDetails,
  gameParamsSchema,
  type GamePgnResponse,
  type GameReplayResponse,
  type GameSeat,
  type GameSnapshot,
  type RoomView,
} from "@neurochess/contracts";
import type { z } from "zod";

import { ApiFailure } from "./errors.js";
import { parsePosition } from "./position.js";
import { validated } from "./transport/http.js";

export function snapshotFor(snapshot: GameSnapshot, gameId?: string): GameSnapshot {
  const { moves } = snapshot;
  if (
    (gameId !== undefined && snapshot.gameId !== gameId) ||
    snapshot.version < moves.length ||
    snapshot.turn !== (moves.length % 2 ? "black" : "white") ||
    parsePosition(snapshot.fen)?.turn !== snapshot.turn ||
    (moves.length > 0 && moves.at(-1)?.fen !== snapshot.fen)
  ) {
    throw new ApiFailure("malformed");
  }
  return snapshot;
}

export function detailsFor<T extends GameDetails>(details: T, gameId?: string): T {
  snapshotFor(details.snapshot, gameId);
  return details;
}

const parameterNames = aiParametersSchema.keyof().options;

function sameSeat(left: GameSeat, right: GameSeat): boolean {
  if (left.type === "human" || right.type === "human") return left.type === right.type;
  return (
    left.provider === right.provider &&
    left.modelId === right.modelId &&
    parameterNames.every((key) => left.parameters[key] === right.parameters[key])
  );
}

export function matchesConfiguration(
  actual: GameDetails["configuration"],
  expected: AiGameConfiguration,
): boolean {
  return (
    actual?.mode === expected.mode &&
    sameSeat(actual.seats.white, expected.seats.white) &&
    sameSeat(actual.seats.black, expected.seats.black)
  );
}

export function roomViewFor(room: RoomView, gameId?: string) {
  const { snapshot, viewer, state } = room;
  snapshotFor(snapshot, gameId);
  if (
    viewer.isOwner !== (viewer.color === room.ownerColor) ||
    (state === "waiting" && snapshot.state !== "paused" && snapshot.state !== "aborted") ||
    (state === "joined" && (snapshot.state === "paused" || snapshot.state === "configuring")) ||
    (room.invitationAvailable && snapshot.state !== "paused")
  ) {
    throw new ApiFailure("malformed");
  }
  return room;
}

export function replayFor(replay: GameReplayResponse, gameId: string): GameReplayResponse {
  snapshotFor(replay.snapshot, gameId);
  if (
    parsePosition(replay.initialFen)?.turn !== "white" ||
    replay.snapshot.moves.some(
      (move) => parsePosition(move.fen)?.turn !== (move.ply % 2 ? "black" : "white"),
    )
  ) {
    throw new ApiFailure("malformed");
  }
  return replay;
}

export function pgnFor(pgn: GamePgnResponse, gameId: string): GamePgnResponse {
  if (pgn.gameId !== gameId) throw new ApiFailure("malformed");
  return pgn;
}

export function inputForGame<T>(schema: z.ZodType<T>, value: unknown): T {
  return validated(schema, value, () => new ApiFailure("malformed"));
}
export function gamePath(gameId: string) {
  return "/games/" + inputForGame(gameParamsSchema, { gameId }).gameId.toLowerCase();
}
