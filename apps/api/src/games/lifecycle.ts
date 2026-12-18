import type { ChessSnapshot, DomainResult } from "@neurochess/chess";
import { isAiGameMode, type LifecycleCommand } from "@neurochess/contracts";
import type { AiExecutionTransaction, GameStateReader, NewGameCommand } from "@neurochess/database";

import type { Principal } from "../identity/principal.js";

import { authorizeGameControl, authorizeHumanSeat } from "./authorization.js";
import type { PreparedGameCommand } from "./command-preparation.js";
import { requireController } from "./controller-presence.js";
import { GameRequestError } from "./errors.js";

export interface HumanCommandResult {
  readonly accepted: DomainResult<ChessSnapshot>;
  readonly pauseReason?: NewGameCommand["pauseReason"];
  readonly resumeControllerId?: string | undefined;
}

export async function applyLifecycle(
  tx: Pick<AiExecutionTransaction, "getAiController" | "clearAiController"> &
    Pick<GameStateReader, "getPauseReason">,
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

  let pauseReason: NewGameCommand["pauseReason"] = "manual";
  if (ai && !command.controllerId) {
    // Re-entry fences even an already paused game. Keep its cause unless we interrupted a step.
    pauseReason = hasReservation
      ? "execution_interrupted"
      : stored.state === "paused"
        ? await tx.getPauseReason(stored.id, stored.version)
        : "recovery";
    await tx.clearAiController(stored.id);
  }
  return {
    accepted: ai && stored.state === "paused" ? { ok: true, value: game.snapshot() } : game.pause(),
    pauseReason,
  };
}
