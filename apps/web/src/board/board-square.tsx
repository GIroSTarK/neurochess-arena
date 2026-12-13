import type { ChessColor } from "@neurochess/contracts";
import { type CSSProperties, type KeyboardEvent, type Ref, useState } from "react";

import type { Piece, Square } from "../position/position";
import type { SquareState } from "../position/squares";
import { cx } from "../ui/cx";

import { PieceIcon } from "./piece-icon";

interface BoardSquareProps {
  readonly state: SquareState;
  readonly travelFrom: string | undefined;
  readonly orientation: ChessColor;
  readonly label: string;
  /** One-based column within the visible row. */
  readonly column: number;
  /** Whether this square holds the board's single tab stop. */
  readonly focusable: boolean;
  readonly showRank: boolean;
  readonly ref: Ref<HTMLButtonElement>;
  readonly onFocus: () => void;
  readonly onActivate: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}

// Keyboard focus uses a dual light/dark keyline plus an inner dashed frame so it
// stays distinct from selection on both square colors.
// Anchor the button to its cell. WebKit can collapse an empty grid button when a move marker appears.
const squareClassName = cx(
  "absolute inset-0 grid size-full place-items-center rounded-none border-0 p-0",
  "focus-visible:z-2 focus-visible:shadow-[inset_0_0_0_3px_var(--color-board-ink-light),inset_0_0_0_5px_var(--color-board-ink-dark)] focus-visible:outline-none",
  "focus-visible:before:pointer-events-none focus-visible:before:absolute focus-visible:before:inset-0.5 focus-visible:before:border focus-visible:before:border-dashed focus-visible:before:border-board-ink-dark focus-visible:before:content-['']",
);

const squareColors = {
  light: "bg-board-light text-board-ink-dark",
  dark: "bg-board-dark text-board-ink-light",
} as const;

const coordinateClassName =
  "pointer-events-none absolute font-mono text-[clamp(0.5625rem,1vw,0.75rem)] leading-none font-medium";

const targetClassName = {
  move: "pointer-events-none absolute aspect-square w-[24%] rounded-full border-2 border-board-ink-light bg-board-ink-dark",
  capture:
    "pointer-events-none absolute inset-[9%] rounded-full border-[3px] border-board-ink-dark shadow-[0_0_0_2px_var(--color-board-ink-light)]",
} as const;

function TravelingPiece({
  piece,
  from,
  to,
  orientation,
}: {
  readonly piece: Piece;
  readonly from: string;
  readonly to: Square;
  readonly orientation: ChessColor;
}) {
  const [settled, setSettled] = useState(false);
  const icon = <PieceIcon {...piece} />;
  if (settled) return icon;
  const direction = orientation === "white" ? 100 : -100;
  const x = (from.charCodeAt(0) - to.charCodeAt(0)) * direction;
  const y = (Number(to[1]) - Number(from[1])) * direction;
  return (
    <span
      aria-hidden="true"
      data-travel-from={from}
      className="pointer-events-none absolute inset-0 grid place-items-center motion-safe:z-3 motion-safe:transition-transform motion-safe:duration-180 motion-safe:ease-arena motion-safe:starting:[translate:var(--piece-origin)]"
      style={{ "--piece-origin": `${x}% ${y}%` } as CSSProperties}
      onTransitionEnd={() => setSettled(true)}
      onTransitionCancel={() => setSettled(true)}
    >
      {icon}
    </span>
  );
}

export function BoardSquare({
  state,
  travelFrom,
  orientation,
  label,
  column,
  focusable,
  showRank,
  ref,
  onFocus,
  onActivate,
  onKeyDown,
}: BoardSquareProps) {
  const { square, piece, target } = state;
  return (
    <div
      role="gridcell"
      className="relative min-h-0 min-w-0"
      aria-colindex={column}
      aria-selected={state.selected}
    >
      <button
        type="button"
        className={cx(squareClassName, state.dark ? squareColors.dark : squareColors.light)}
        ref={ref}
        data-square={square}
        data-selected={state.selected || undefined}
        data-check={state.kingInCheck || undefined}
        data-last-move={state.lastMove || undefined}
        data-target={target === null ? undefined : target === "move" ? "move" : "capture"}
        aria-label={label}
        tabIndex={focusable ? 0 : -1}
        onFocus={onFocus}
        onClick={onActivate}
        onKeyDown={onKeyDown}
      >
        {state.lastMove ? (
          <span
            className="pointer-events-none absolute inset-[5%] corner-marks"
            aria-hidden="true"
          />
        ) : null}
        {piece &&
          (travelFrom ? (
            <TravelingPiece
              key={travelFrom}
              piece={piece}
              from={travelFrom}
              to={square}
              orientation={orientation}
            />
          ) : (
            <PieceIcon {...piece} />
          ))}
        {target ? (
          <span
            className={target === "move" ? targetClassName.move : targetClassName.capture}
            aria-hidden="true"
          />
        ) : null}
        {state.kingInCheck ? (
          <span
            className="absolute top-[4%] right-[4%] grid aspect-square w-[27%] place-items-center rounded-full border border-board-ink-dark bg-danger font-ui text-[clamp(0.625rem,1.4vw,1.125rem)] leading-none font-bold text-board-ink-dark shadow-[0_0_0_1px_var(--color-board-ink-light)]"
            aria-hidden="true"
          >
            !
          </span>
        ) : null}
        {state.selected ? (
          <span
            className="pointer-events-none absolute inset-[7%] border-2 border-board-ink-dark shadow-[0_0_0_2px_var(--color-board-ink-light)]"
            aria-hidden="true"
          />
        ) : null}
      </button>
      {showRank ? (
        <span
          className={cx(
            coordinateClassName,
            "top-[3px] left-[3px] z-3 lg:hidden",
            state.dark ? "text-board-ink-light" : "text-board-ink-dark",
          )}
          aria-hidden="true"
        >
          {square[1]}
        </span>
      ) : null}
    </div>
  );
}
