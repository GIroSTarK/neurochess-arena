import { performance } from "node:perf_hooks";

import { type ChessGame, restoreGame } from "@neurochess/chess";
import {
  type GameConfiguration,
  gameLifecycleSchema,
  type GameSnapshot,
} from "@neurochess/contracts";
import type { StoredGame, StoredMove, StoredParticipant } from "@neurochess/database";

import type { GameIdentity } from "../identity/principal.js";
import { observe } from "../monitoring/operations.js";

import { authorizeGameRead } from "./authorization.js";
import { configurationOf } from "./configuration.js";
import { GameIntegrityError } from "./errors.js";
import { transportSnapshot } from "./snapshot.js";
import type {
  GameAuthorizationReader,
  GameRestorationReader,
  MoveReader,
  RoomAccessReader,
} from "./transactions.js";

export interface RestoredGame {
  readonly game: ChessGame;
  readonly snapshot: GameSnapshot;
  readonly moves: StoredMove[];
  readonly participants: StoredParticipant[];
  readonly configuration: GameConfiguration | null;
}

export async function restoreAuthorizedGame(
  reader: GameRestorationReader,
  principal: GameIdentity,
  stored: StoredGame,
  sandboxEnabled: boolean,
): Promise<RestoredGame> {
  const authorized = await readAuthorizedGame(reader, principal, stored, sandboxEnabled);
  return restorePosition(reader, authorized);
}

export async function readAuthorizedGame(
  reader: GameAuthorizationReader,
  principal: GameIdentity,
  stored: StoredGame,
  sandboxEnabled: boolean,
) {
  return authorizeParticipants(
    reader,
    principal,
    stored,
    sandboxEnabled,
    await reader.getParticipants(stored.id),
  );
}

export async function authorizeParticipants(
  reader: RoomAccessReader,
  principal: GameIdentity,
  stored: StoredGame,
  sandboxEnabled: boolean,
  participants: StoredParticipant[],
) {
  // Never reconstruct or disclose a private position before establishing access.
  authorizeGameRead(
    principal,
    stored,
    participants,
    sandboxEnabled,
    stored.mode === "human_vs_human" && principal.kind === "account"
      ? await reader.hasRetainedRoomAccess(stored.id, principal.userId)
      : false,
  );
  if (participants.length !== 2 || new Set(participants.map((seat) => seat.color)).size !== 2) {
    throw new GameIntegrityError();
  }
  const room = stored.mode === "human_vs_human" ? await reader.getRoom(stored.id) : undefined;
  const configuration = configurationOf(stored, participants, room);
  return { stored, participants, configuration, room };
}

export type AuthorizedGame = Awaited<ReturnType<typeof readAuthorizedGame>>;

export async function restorePosition(
  reader: MoveReader,
  { stored, participants, configuration, room }: AuthorizedGame,
): Promise<RestoredGame> {
  const moves = await reader.getMoves(stored.id);
  if (room?.state === "waiting" && moves.length !== 0) throw new GameIntegrityError();
  const lifecycle = gameLifecycleSchema.safeParse({
    state: stored.state,
    result: stored.result,
    terminationReason: stored.terminationReason,
  });
  if (!lifecycle.success) throw new GameIntegrityError();
  const started = performance.now();
  const restored = restoreGame({
    moves: moves.map((move) => move.uci),
    lifecycle: lifecycle.data,
  });
  observe(reader.operations, (sink) => sink.duration("gameRestore", performance.now() - started));
  if (!restored.ok) throw new GameIntegrityError();
  const domain = restored.value.snapshot();
  if (domain.fen !== stored.fen || domain.pgn !== stored.pgn) throw new GameIntegrityError();
  let previousVersion = 0;
  for (const [index, move] of moves.entries()) {
    const replayed = domain.moves[index];
    if (
      replayed?.ply !== move.ply ||
      replayed.san !== move.san ||
      replayed.fen !== move.fen ||
      !Number.isSafeInteger(move.version) ||
      move.version <= previousVersion ||
      move.version > stored.version
    ) {
      throw new GameIntegrityError();
    }
    previousVersion = move.version;
  }
  const snapshot = transportSnapshot(stored.id, stored.version, domain);
  return { game: restored.value, snapshot, moves, participants, configuration };
}
