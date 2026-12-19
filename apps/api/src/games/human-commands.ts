import type { GameSnapshot, LifecycleCommand, MoveCommand } from "@neurochess/contracts";
import type { RunGameTransaction } from "@neurochess/database";

import type { Principal } from "../identity/principal.js";
import { requireActivePrincipal } from "../identity/validity.js";
import type { RoomEvents } from "../realtime/room-events.js";

import { authorizeHumanSeat } from "./authorization.js";
import { persistCommand } from "./command-persistence.js";
import {
  type CommandScope,
  type PreparedGameCommand,
  prepareGameCommand,
} from "./command-preparation.js";
import { requireAiWriteAuthority } from "./controller-presence.js";
import { GameIntegrityError, GameRequestError } from "./errors.js";
import { applyLifecycle, type HumanCommandResult } from "./lifecycle.js";
import type { HumanCommandTransaction } from "./transactions.js";

function playHumanMove(
  principal: Principal,
  { stored, participants, snapshot, game }: PreparedGameCommand,
  command: MoveCommand,
  sandboxEnabled: boolean,
): HumanCommandResult {
  if (stored.state !== "active") throw new GameRequestError("INVALID_GAME_STATE");
  authorizeHumanSeat(principal, stored, participants, snapshot.turn, sandboxEnabled);
  return { accepted: game.playMove(command.move) };
}

export function createHumanCommands(
  repository: { write: RunGameTransaction<HumanCommandTransaction> },
  sandboxEnabled: boolean,
  roomEvents?: RoomEvents,
) {
  async function execute(
    principal: Principal,
    command: MoveCommand | LifecycleCommand,
    scope?: CommandScope,
  ): Promise<GameSnapshot> {
    const result = await repository.write(async (tx) => {
      const prepared = await prepareGameCommand(tx, principal, command, { sandboxEnabled, scope });
      const { stored, commandId } = prepared;
      const isMove = "move" in command;
      const { accepted, pauseReason, resumeControllerId } = isMove
        ? playHumanMove(principal, prepared, command, sandboxEnabled)
        : await applyLifecycle(tx, principal, prepared, command, sandboxEnabled);
      if (!accepted.ok) {
        const { code } = accepted.error;
        if (code === "ILLEGAL_MOVE" || code === "INVALID_UCI" || code === "INVALID_GAME_STATE") {
          throw new GameRequestError(code);
        }
        throw new GameIntegrityError();
      }
      const snapshot = await persistCommand(
        tx,
        stored,
        commandId,
        isMove ? "move" : command.action,
        accepted.value,
        pauseReason,
      );
      if (resumeControllerId) {
        await requireAiWriteAuthority(tx, principal, {
          gameId: stored.id,
          controllerId: resumeControllerId,
        });
      } else {
        await requireActivePrincipal(tx, principal);
      }
      return { snapshot, roomChanged: stored.mode === "human_vs_human" };
    });
    if (result.roomChanged) roomEvents?.publish(result.snapshot.gameId);
    return result.snapshot;
  }

  return { move: execute, lifecycle: execute };
}
