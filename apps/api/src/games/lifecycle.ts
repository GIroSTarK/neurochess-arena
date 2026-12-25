import type { ChessSnapshot, DomainResult } from "@neurochess/chess";
import { isAiGameMode, type LifecycleCommand, type PauseReason } from "@neurochess/contracts";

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
  readonly resumeControllerId?: string | undefined;
}

export async function applyLifecycle(
  tx: LifecycleTransaction,
  principal: Principal,
  { stored, participants, game, hasReservation }: PreparedGameCommand,
  command: LifecycleCommand,
  sandboxEnabled: boolean,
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
    authorizeHumanSeat(principal, stored, participants, command.losingColor, sandboxEnabled);
    return { accepted: game.resignHuman(command.losingColor) };
  }

  authorizeGameControl(principal, stored);
  const ai = isAiGameMode(stored.mode);
  if (command.action === "resume" && ai) {
    await requireController(tx, stored.id, command.controllerId);
    return { accepted: game.resume(), resumeControllerId: command.controllerId };
  }
  if (command.action !== "pause") return { accepted: game[command.action]() };

  let pauseReason: PauseReason = "manual";
  if (ai && !command.controllerId) {
    // Re-entry fences even an already paused game. Keep its cause unless we interrupted a step.
    pauseReason = hasReservation
      ? "execution_interrupted"
      : stored.state === "paused"
        ? await requirePauseReason(tx, stored)
        : "recovery";
    await tx.clearAiController(stored.id);
  }
  return {
    accepted: ai && stored.state === "paused" ? { ok: true, value: game.snapshot() } : game.pause(),
    pauseReason,
  };
}
