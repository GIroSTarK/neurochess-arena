import type { ChessSnapshot } from "@neurochess/chess";
import { type GameSnapshot, gameSnapshotSchema } from "@neurochess/contracts";

import { GameIntegrityError } from "./errors.js";

export function transportSnapshot(
  gameId: string,
  version: number,
  snapshot: ChessSnapshot,
): GameSnapshot {
  const result = gameSnapshotSchema.safeParse({ ...snapshot, gameId, version });
  if (!result.success) throw new GameIntegrityError();

  return result.data;
}

export function positionOf(snapshot: GameSnapshot) {
  return {
    state: snapshot.state,
    result: snapshot.result,
    terminationReason: snapshot.terminationReason,
    fen: snapshot.fen,
    pgn: snapshot.pgn,
    version: snapshot.version,
  };
}
