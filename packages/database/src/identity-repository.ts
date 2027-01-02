import { and, eq, gt, sql } from "drizzle-orm";

import type { SelectExecutor } from "./client.js";
import { session, user } from "./schema/auth.js";
import { guestSessions } from "./schema/games.js";
import { profiles } from "./schema/profiles.js";

export type StoredGuestSession = typeof guestSessions.$inferSelect;

export interface IdentityReader {
  getGuest(id: string): Promise<StoredGuestSession | undefined>;
  hasAccountSession(userId: string, sessionId: string): Promise<boolean>;
  getAccountUsername(userId: string): Promise<string | null>;
}

export interface IdentityLocks {
  lockGuest(id: string): Promise<StoredGuestSession | undefined>;
  lockAccount(id: string): Promise<void>;
}

export interface IdentityTransaction extends IdentityReader, IdentityLocks {}

export function activeGuestSession(id: string) {
  return and(eq(guestSessions.id, id), gt(guestSessions.expiresAt, sql`clock_timestamp()`));
}

export function activeAccountSession(userId: string, sessionId: string) {
  return and(
    eq(session.id, sessionId),
    eq(session.userId, userId),
    // Better Auth stores UTC in timestamp-without-time-zone columns.
    gt(session.expiresAt, sql`clock_timestamp() at time zone 'UTC'`),
  );
}

export function identityReaderFor(db: SelectExecutor): IdentityReader {
  return {
    async getGuest(id) {
      const [guest] = await db.select().from(guestSessions).where(activeGuestSession(id));

      return guest;
    },
    async hasAccountSession(userId, sessionId) {
      const [active] = await db
        .select({ id: session.id })
        .from(session)
        .where(activeAccountSession(userId, sessionId));

      return active !== undefined;
    },
    async getAccountUsername(userId) {
      const [profile] = await db
        .select({ username: profiles.username })
        .from(profiles)
        .where(eq(profiles.userId, userId));

      return profile?.username ?? null;
    },
  };
}

export function identityTransactionFor(tx: SelectExecutor): IdentityTransaction {
  const reader = identityReaderFor(tx);

  return {
    ...reader,
    async lockGuest(id) {
      await tx
        .select({ id: guestSessions.id })
        .from(guestSessions)
        .where(eq(guestSessions.id, id))
        .for("update");

      // Check expiry after any lock wait, using the database clock.
      return reader.getGuest(id);
    },
    async lockAccount(id) {
      await tx.select({ id: user.id }).from(user).where(eq(user.id, id)).for("update");
    },
  };
}
