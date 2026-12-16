import { FILES, RANKS, type Square } from "@neurochess/client/presentation";
import type { ChessColor } from "@neurochess/contracts";

export {
  isSquare,
  parsePosition,
  type Piece,
  type PieceKind,
  type Position,
  type PromotionKind,
  type Square,
} from "@neurochess/client/presentation";

export function visualRows(orientation: ChessColor): Square[][] {
  const files = orientation === "white" ? FILES : FILES.toReversed();
  const ranks = orientation === "white" ? RANKS.toReversed() : RANKS;
  return ranks.map((rank) => files.map((file): Square => `${file}${rank}`));
}
