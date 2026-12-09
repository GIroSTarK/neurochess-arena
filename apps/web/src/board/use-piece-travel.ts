import type { ChessColor, GameSnapshot, MoveRecord } from "@neurochess/contracts";
import { useState } from "react";

import { standardPositionPreview } from "../position/preview";

type Origins = Readonly<Record<string, string>>;

function moveOrigins({ uci, san }: MoveRecord): Origins {
  const origins: Record<string, string> = { [uci.slice(2, 4)]: uci.slice(0, 2) };
  if (san.startsWith("O-O")) {
    const rank = uci.charAt(1);
    const queenside = san.startsWith("O-O-O");
    origins[(queenside ? "d" : "f") + rank] = (queenside ? "a" : "h") + rank;
  }
  return origins;
}

/** Only a single appended live move can travel from the position the viewer just saw. */
export function usePieceTravel(
  snapshot: GameSnapshot | undefined,
  orientation: ChessColor,
): Origins {
  const gameId = snapshot?.gameId;
  const fen = snapshot?.fen;
  const ply = snapshot?.moves.length ?? 0;
  const [previous, setPrevious] = useState({
    gameId,
    fen,
    ply,
    orientation,
    origins: {},
  });
  if (
    previous.gameId !== gameId ||
    previous.fen !== fen ||
    previous.ply !== ply ||
    previous.orientation !== orientation
  ) {
    const move = snapshot?.moves.at(-1);
    const origins =
      move &&
      previous.gameId === gameId &&
      previous.orientation === orientation &&
      ply === previous.ply + 1 &&
      move.fen === fen &&
      previous.fen === (snapshot?.moves.at(-2)?.fen ?? standardPositionPreview.fen)
        ? moveOrigins(move)
        : {};
    setPrevious({ gameId, fen, ply, orientation, origins });
  }
  return previous.origins;
}
