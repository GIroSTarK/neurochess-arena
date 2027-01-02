import {
  type DatabaseConnection,
  gameParticipants,
  games,
  guestSessions,
  lockSharedRooms,
} from "@neurochess/database";
import { inArray, or } from "drizzle-orm";

export async function deleteBrowserGuests(database: DatabaseConnection, ids: string[]) {
  if (!ids.length) return;
  await database.db.transaction(async (tx) => {
    // A final request can still hold the guest lock when the page closes.
    // Follow the API's gate → guest → game order even during fixture teardown.
    await lockSharedRooms(tx);
    await tx
      .select({ id: guestSessions.id })
      .from(guestSessions)
      .where(inArray(guestSessions.id, ids))
      .orderBy(guestSessions.id)
      .for("update");
    const owned = await tx
      .select({ id: games.id })
      .from(games)
      .where(
        or(
          inArray(games.ownerGuestSessionId, ids),
          inArray(
            games.id,
            tx
              .select({ id: gameParticipants.gameId })
              .from(gameParticipants)
              .where(inArray(gameParticipants.guestSessionId, ids)),
          ),
        ),
      )
      .orderBy(games.id)
      .for("update");

    if (owned.length) {
      await tx.delete(games).where(
        inArray(
          games.id,
          owned.map(({ id }) => id),
        ),
      );
    }

    await tx.delete(guestSessions).where(inArray(guestSessions.id, ids));
  });
}
