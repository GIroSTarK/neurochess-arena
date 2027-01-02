import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNotNull,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";

import type { DatabaseConnection, SelectExecutor } from "./client.js";
import type { GamePositionUpdate, StoredGame, StoredMove } from "./game-records.js";
import { gameAnalysisSamples } from "./schema/analysis.js";
import { gameSlots } from "./schema/game-slots.js";
import { gameParticipants, games, guestSessions, moves } from "./schema/games.js";
import { rooms } from "./schema/rooms.js";
import { roomHistoryAccess } from "./schema/shared-history.js";

export type HistoryRemovalExecutor = Pick<DatabaseConnection["db"], "select" | "delete">;
export type AccountRemovalExecutor = Pick<DatabaseConnection["db"], "select" | "update" | "delete">;
export type AbortSharedGame = (game: StoredGame, moves: StoredMove[]) => GamePositionUpdate;

// Every shared writer enters this gate before taking any identity or game write lock.
export async function lockSharedRooms(
  db: Pick<DatabaseConnection["db"], "execute">,
): Promise<void> {
  await db.execute(sql`select pg_advisory_xact_lock(1848788328, 4)`);
}

export function retainedRoomAccess(db: SelectExecutor, userId?: string) {
  return db
    .select({ gameId: roomHistoryAccess.gameId })
    .from(roomHistoryAccess)
    .where(
      and(
        eq(roomHistoryAccess.gameId, games.id),
        userId === undefined ? undefined : eq(roomHistoryAccess.userId, userId),
      ),
    );
}

function guestBindings(db: SelectExecutor) {
  return db
    .select({ id: gameParticipants.id })
    .from(gameParticipants)
    .where(and(eq(gameParticipants.gameId, games.id), isNotNull(gameParticipants.guestSessionId)));
}

// Bind one UUID array so even an unbounded history cannot exhaust the parameter limit.
function lockedGameIds(records: { id: string }[]) {
  return sql`any(${sql.param(records.map(({ id }) => id))}::uuid[])`;
}

async function removeAccessAndPurge(db: HistoryRemovalExecutor, userId: string, ids: SQL) {
  await db
    .delete(roomHistoryAccess)
    .where(and(eq(roomHistoryAccess.gameId, ids), eq(roomHistoryAccess.userId, userId)));
  await db
    .delete(games)
    .where(
      and(
        eq(games.id, ids),
        eq(games.mode, "human_vs_human"),
        inArray(games.state, ["completed", "aborted"]),
        notExists(retainedRoomAccess(db)),
        notExists(guestBindings(db)),
      ),
    );
}

export async function removeRoomHistory(
  db: HistoryRemovalExecutor,
  userId: string,
  gameId?: string,
) {
  const records = await db
    .select({ id: games.id, hasGuest: exists(guestBindings(db)).mapWith(Boolean) })
    .from(games)
    .where(
      and(
        eq(games.mode, "human_vs_human"),
        inArray(games.state, ["completed", "aborted"]),
        inArray(
          games.id,
          db
            .select({ gameId: roomHistoryAccess.gameId })
            .from(roomHistoryAccess)
            .where(eq(roomHistoryAccess.userId, userId)),
        ),
        gameId === undefined ? undefined : eq(games.id, gameId),
      ),
    )
    .orderBy(asc(games.id))
    .for("update");
  if (!records.length) return { needsGuestCleanup: false };
  const ids = lockedGameIds(records);
  await db
    .delete(gameAnalysisSamples)
    .where(and(eq(gameAnalysisSamples.gameId, ids), eq(gameAnalysisSamples.userId, userId)));
  await removeAccessAndPurge(db, userId, ids);

  return { needsGuestCleanup: records.some((record) => record.hasGuest) };
}

export async function deleteAccountRooms(
  db: AccountRemovalExecutor,
  userId: string,
  abort: AbortSharedGame,
) {
  const records = await db
    .select()
    .from(games)
    .where(
      and(
        eq(games.mode, "human_vs_human"),
        or(
          eq(games.ownerUserId, userId),
          inArray(
            games.id,
            db
              .select({ gameId: gameParticipants.gameId })
              .from(gameParticipants)
              .where(eq(gameParticipants.userId, userId)),
          ),
          inArray(
            games.id,
            db
              .select({ gameId: roomHistoryAccess.gameId })
              .from(roomHistoryAccess)
              .where(eq(roomHistoryAccess.userId, userId)),
          ),
        ),
      ),
    )
    .orderBy(asc(games.id))
    .for("update");
  if (!records.length) return;

  for (const game of records) {
    if (game.state === "active" || game.state === "paused") {
      const history = await db
        .select()
        .from(moves)
        .where(eq(moves.gameId, game.id))
        .orderBy(asc(moves.ply));
      await db
        .update(games)
        .set({ ...abort(game, history), updatedAt: sql`clock_timestamp()` })
        .where(eq(games.id, game.id));
      await db.delete(gameSlots).where(eq(gameSlots.gameId, game.id));
    }
  }

  const ids = lockedGameIds(records);
  await db
    .update(rooms)
    .set({ invitationDigest: null })
    .where(and(eq(rooms.gameId, ids), isNotNull(rooms.invitationDigest)));
  await db
    .update(gameParticipants)
    .set({ userId: null })
    .where(and(eq(gameParticipants.gameId, ids), eq(gameParticipants.userId, userId)));
  // Anonymization must not change the immutable terminal history ordering.
  await db
    .update(games)
    .set({ ownerUserId: null })
    .where(and(eq(games.id, ids), eq(games.ownerUserId, userId)));
  await removeAccessAndPurge(db, userId, ids);
}

const sweeps = new WeakMap<DatabaseConnection, { running: Promise<void>; next?: Promise<void> }>();

export function cleanupSharedRooms(connection: DatabaseConnection): Promise<void> {
  const active = sweeps.get(connection);

  if (active) {
    // A commit can land after candidate selection. Share one fresh pass, even on failure.
    const again = () => cleanupSharedRooms(connection);

    return (active.next ??= active.running.then(again, again));
  }

  const running = sweepSharedRooms(connection).finally(() => sweeps.delete(connection));
  sweeps.set(connection, { running });

  return running;
}

async function sweepSharedRooms(connection: DatabaseConnection): Promise<void> {
  const db = connection.db;
  // An unlocked scan selects work only. Eligibility is rechecked after renewal's row lock.
  const candidates = await db
    .selectDistinct({ guestId: guestSessions.id })
    .from(guestSessions)
    .innerJoin(gameParticipants, eq(gameParticipants.guestSessionId, guestSessions.id))
    .innerJoin(games, eq(games.id, gameParticipants.gameId))
    .where(
      and(
        // Bound the ordered guest index scan before looking up games for unrelated seats.
        isNotNull(gameParticipants.guestSessionId),
        eq(games.mode, "human_vs_human"),
        inArray(games.state, ["completed", "aborted"]),
        notExists(retainedRoomAccess(db)),
        sql`${guestSessions.expiresAt} <= clock_timestamp()`,
      ),
    )
    .orderBy(asc(guestSessions.id))
    .limit(100);

  for (const { guestId } of candidates) {
    await db.transaction(async (tx) => {
      await lockSharedRooms(tx);
      const [guest] = await tx
        .select({ id: guestSessions.id })
        .from(guestSessions)
        .where(eq(guestSessions.id, guestId))
        .for("update");
      if (!guest) return;
      const [expired] = await tx
        .select({ id: guestSessions.id })
        .from(guestSessions)
        .where(
          and(eq(guestSessions.id, guestId), sql`${guestSessions.expiresAt} <= clock_timestamp()`),
        );
      if (!expired) return;
      const records = await tx
        .select({ id: games.id })
        .from(games)
        .where(
          and(
            eq(games.mode, "human_vs_human"),
            inArray(games.state, ["completed", "aborted"]),
            notExists(retainedRoomAccess(tx)),
            inArray(
              games.id,
              tx
                .select({ gameId: gameParticipants.gameId })
                .from(gameParticipants)
                .where(eq(gameParticipants.guestSessionId, guestId)),
            ),
          ),
        )
        .orderBy(asc(games.id))
        .for("update");
      if (records.length) await tx.delete(games).where(eq(games.id, lockedGameIds(records)));
    });
  }
}
