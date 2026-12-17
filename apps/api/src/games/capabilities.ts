import type { GameCapabilities } from "@neurochess/contracts";
import type { StoredAiTurnReservation, StoredGame, StoredParticipant } from "@neurochess/database";

import type { GameIdentity } from "../identity/principal.js";

import { controlsHumanSeat, ownsGame } from "./authorization.js";
import type { RestoredGame } from "./restoration.js";

export function gameCapabilities(
  principal: GameIdentity,
  game: StoredGame,
  { snapshot, configuration, participants }: RestoredGame,
  options: {
    readonly sandboxEnabled: boolean;
    readonly execution?: StoredAiTurnReservation["state"] | undefined;
  },
): GameCapabilities {
  const { execution, sandboxEnabled } = options;
  const active = snapshot.state === "active";
  const paused = snapshot.state === "paused";
  const owner = ownsGame(principal, game);
  const room = game.mode === "human_vs_human";
  const controls = owner && !room;
  const aiTurn = controls && configuration?.seats[snapshot.turn].type === "ai" && !execution;
  const controlledSeat = (seat: StoredParticipant) =>
    controlsHumanSeat(principal, game, seat, sandboxEnabled);

  return {
    canMove:
      active && participants.some((seat) => seat.color === snapshot.turn && controlledSeat(seat)),
    // A step keeps the board paused, but Pause can still interrupt its execution.
    canPause: controls && (active || (paused && execution !== undefined)),
    canResume: controls && paused && !execution,
    canStep: paused && aiTurn,
    canRequestAiTurn: active && aiTurn,
    canAbort: owner && (active || paused),
    canResign: (active || (paused && !room)) && participants.some(controlledSeat),
    aiTurnInProgress: execution === "in_flight",
    requiresRecovery: execution === "blocked",
  };
}
