import type { ChessSnapshot, DomainResult } from "@neurochess/chess";
import type { LifecycleCommand, PauseReason } from "@neurochess/contracts";

import type { Principal } from "../identity/principal.js";

import { authorizeGameControl, authorizeHumanSeat } from "./authorization.js";
import { requirePauseReason } from "./command-persistence.js";
import type { PreparedGameCommand } from "./command-preparation.js";
import { requireController } from "./controller-presence.js";
import { GameRequestError } from "./errors.js";
import type { LifecycleTransaction } from "./transactions.js";

export interface HumanCommandResult {
  readonly accepted: DomainResult<ChessSnapshot>;
  readonly pauseReason?: PauseReason;
  readonly controllerId?: string | undefined;
}

export async function applyLifecycle(
  tx: LifecycleTransaction,
  principal: Principal,
  { stored, participants, game, hasReservation }: PreparedGameCommand,
  command: LifecycleCommand,
): Promise<HumanCommandResult> {
  if (stored.mode === "human_vs_human") {
    if (command.action === "pause" || command.action === "resume") {
      throw new GameRequestError("FORBIDDEN");
    }

    if (command.action === "resign" && stored.state !== "active") {
      throw new GameRequestError("INVALID_GAME_STATE");
    }
  }

  if (command.action === "resign") {
    authorizeHumanSeat(principal, stored, participants, command.losingColor);

    return { accepted: game.resignHuman(command.losingColor) };
  }

  authorizeGameControl(principal, stored);

  if (command.action === "resume") {
    await requireController(tx, stored.id, command.controllerId);

    return { accepted: game.resume(), controllerId: command.controllerId };
  }

  if (command.action !== "pause") return { accepted: game[command.action]() };

  let pauseReason: PauseReason;

  if (command.controllerId) {
    await requireController(tx, stored.id, command.controllerId);

    if (stored.state === "paused" && !hasReservation) {
      throw new GameRequestError("INVALID_GAME_STATE");
    }

    pauseReason = "manual";
  } else {
    // Re-entry fences even an already paused game. Keep its cause unless we interrupted a step.
    pauseReason = hasReservation
      ? "execution_interrupted"
      : stored.state === "paused"
        ? await requirePauseReason(tx, stored)
        : "recovery";
    await tx.clearAiController(stored.id);
  }

  return {
    accepted: stored.state === "paused" ? { ok: true, value: game.snapshot() } : game.pause(),
    pauseReason,
    controllerId: command.controllerId,
  };
}
