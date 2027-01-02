import type { ChessSnapshot } from "@neurochess/chess";
import {
  type GameSnapshot,
  isAiGameMode,
  type PauseReason,
  pauseReasonSchema,
} from "@neurochess/contracts";
import type { GameStateReader, NewGameCommand, StoredGame } from "@neurochess/database";

import { GameIntegrityError } from "./errors.js";
import { positionOf, transportSnapshot } from "./snapshot.js";
import type { CommandPersistenceTransaction } from "./transactions.js";

export async function requirePauseReason(
  reader: Pick<GameStateReader, "getPauseReason">,
  game: Pick<StoredGame, "id" | "version">,
): Promise<PauseReason> {
  const reason = pauseReasonSchema.safeParse(await reader.getPauseReason(game.id, game.version));
  if (!reason.success) throw new GameIntegrityError();

  return reason.data;
}

export async function persistCommand(
  tx: CommandPersistenceTransaction,
  stored: StoredGame,
  commandId: string,
  kind: NewGameCommand["kind"],
  accepted: ChessSnapshot,
  pauseReason?: PauseReason,
): Promise<GameSnapshot> {
  const snapshot = transportSnapshot(stored.id, stored.version + 1, accepted);
  // A waiting human room uses a paused board. Invitation changes are not gameplay pauses.
  const requiresCause = snapshot.state === "paused" && stored.mode !== "human_vs_human";
  if (requiresCause !== (pauseReason != null)) throw new GameIntegrityError();
  await tx.appendCommand({
    gameId: stored.id,
    commandId,
    version: snapshot.version,
    kind,
    pauseReason,
  });

  if (kind === "move") {
    const move = snapshot.moves.at(-1);
    if (!move) throw new GameIntegrityError();
    await tx.appendMove({ ...move, gameId: stored.id, commandId, version: snapshot.version });
  }

  if (!(await tx.updatePosition(stored.id, stored.version, positionOf(snapshot)))) {
    throw new GameIntegrityError();
  }

  if (isAiGameMode(stored.mode)) {
    await tx.invalidateAiExecution(stored.id);

    if (snapshot.state === "completed" || snapshot.state === "aborted") {
      await tx.clearAiController(stored.id);
    }
  }

  if (
    stored.mode === "human_vs_human" &&
    (snapshot.state === "completed" || snapshot.state === "aborted")
  ) {
    await tx.setRoomInvitation(stored.id, null);
  }

  return snapshot;
}
