import { sql } from "drizzle-orm";
import { check, index, pgTable, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { user } from "./auth.js";
import { games, guestSessions } from "./games.js";

export const gameSlots = pgTable(
  "game_slots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => user.id),
    guestSessionId: uuid("guest_session_id").references(() => guestSessions.id),
  },
  (table) => [
    index("game_slots_game_idx").on(table.gameId),
    uniqueIndex("game_slots_account_unique").on(table.userId),
    uniqueIndex("game_slots_guest_unique").on(table.guestSessionId),
    check(
      "game_slots_identity_check",
      sql`num_nonnulls(${table.userId}, ${table.guestSessionId}) = 1`,
    ),
  ],
);
