import { randomUUID } from "node:crypto";

import { roomIssuedResponseSchema } from "@neurochess/contracts";
import {
  authAccounts,
  authSessions,
  authUsers,
  authVerifications,
  gameAnalysisSamples,
  games,
  guestSessions,
  providerCredentials,
  reconcileRestoredDatabase,
  rooms,
  runMigrations,
} from "@neurochess/database";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { expect, it } from "vitest";

import { withEmptyDatabase } from "../../../test/empty-database.js";
import { createAccountAuth } from "../src/auth/service.js";
import { abortSharedGame } from "../src/games/account-deletion.js";

import { authEnvironment } from "./account-game-helpers.js";
import { analysisSample } from "./analysis-helpers.js";
import { createTestMailbox } from "./auth-mailbox.js";
import { RoomApiHarness } from "./room-api-helpers.js";

it("reconciles deletions and superseded passwords while preserving the surviving room participant", async () => {
  await withEmptyDatabase(async (maintenance, connect) => {
    const harness = new RoomApiHarness(connect);

    try {
      await runMigrations(maintenance);
      const { api, owner, room, invitation } = await harness.room();
      const peer = await harness.account(api);
      const waitingOwner = await harness.account(api);
      const operation = await harness.operation(api, waitingOwner.cookie);
      const waiting = roomIssuedResponseSchema.parse(
        (
          await harness.post(api, waitingOwner.cookie, "/rooms", {
            operationId: operation.operationId,
            ownerColor: "white",
          })
        ).json(),
      ).room.snapshot;
      const guest = await harness.guest(api);
      const joined = await harness.join(api, peer.cookie, invitation, randomUUID());
      expect(
        (
          await harness.post(api, peer.cookie, `/games/${room.snapshot.gameId}/analysis`, {
            samples: [analysisSample(joined.snapshot)],
          })
        ).statusCode,
      ).toBe(200);
      const soloOwner = await harness.account(api);
      const solo = (await harness.createGame(api, soloOwner.cookie)).snapshot;
      const credentialId = randomUUID();
      expect(
        (
          await harness.postAsAccount(api, peer, "/credentials", {
            credentialId,
            provider: "openai",
            label: "Fixture",
            apiKey: "synthetic-revoked-key",
            save: true,
          })
        ).statusCode,
      ).toBe(201);
      await maintenance.db.insert(authVerifications).values({
        id: randomUUID(),
        identifier: "synthetic-recovery-record",
        value: peer.principal.userId,
        expiresAt: new Date(Date.now() + 3600_000),
      });
      await maintenance.db
        .update(authSessions)
        .set({ createdAt: new Date(0), expiresAt: new Date(1) });
      expect((await harness.deleteAccount(api, owner)).statusCode).toBe(401);
      await harness.close(api);
      const manifest = {
        confirm: "reconcile-isolated-restore-v2",
        accounts: [owner.principal.userId, soloOwner.principal.userId],
        invalidatePasswords: [peer.principal.userId],
        history: [],
        credentials: [{ userId: peer.principal.userId, credentialId }],
        guests: [guest.id],
        invitations: [waiting.gameId],
        invalidateSessions: true,
      };
      const otherConnection = connect();

      try {
        await otherConnection.check();
        await expect(
          reconcileRestoredDatabase(maintenance, manifest, abortSharedGame),
        ).rejects.toThrow("RESTORE_RECONCILIATION_REFUSED");
      } finally {
        await otherConnection.close();
      }

      for (const incomplete of [
        { ...manifest, confirm: "reconcile-isolated-restore-v1" },
        { ...manifest, invalidatePasswords: undefined },
        { ...manifest, history: [{ userId: peer.principal.userId }] },
      ]) {
        await expect(
          reconcileRestoredDatabase(maintenance, incomplete, abortSharedGame),
        ).rejects.toMatchObject({ name: "ZodError" });
      }

      await expect(
        reconcileRestoredDatabase(
          maintenance,
          {
            ...manifest,
            history: [{ userId: waitingOwner.principal.userId, gameId: waiting.gameId }],
          },
          abortSharedGame,
        ),
      ).rejects.toThrow("RESTORE_HISTORY_UNFINISHED");
      const peerMethod = eq(authAccounts.userId, peer.principal.userId);
      await maintenance.db
        .update(authAccounts)
        .set({ providerId: "google", password: null })
        .where(eq(authAccounts.userId, waitingOwner.principal.userId));

      for (const invalidId of [
        randomUUID(),
        peer.principal.userId,
        owner.principal.userId,
        waitingOwner.principal.userId,
      ]) {
        await expect(
          reconcileRestoredDatabase(
            maintenance,
            { ...manifest, invalidatePasswords: [peer.principal.userId, invalidId] },
            abortSharedGame,
          ),
        ).rejects.toThrow("RESTORE_PASSWORD_METHOD_MISMATCH");
        expect(
          await maintenance.db.$count(authUsers, eq(authUsers.id, owner.principal.userId)),
        ).toBe(1);
        expect(
          await maintenance.db.$count(
            authAccounts,
            and(peerMethod, isNotNull(authAccounts.password)),
          ),
        ).toBe(1);
      }

      await reconcileRestoredDatabase(maintenance, manifest, abortSharedGame);
      expect(await maintenance.db.$count(authUsers, eq(authUsers.id, owner.principal.userId))).toBe(
        0,
      );
      expect(await maintenance.db.$count(games, eq(games.id, solo.gameId))).toBe(0);
      expect(await maintenance.db.$count(providerCredentials)).toBe(0);
      expect(await maintenance.db.$count(authSessions)).toBe(0);
      expect(await maintenance.db.$count(authVerifications)).toBe(0);
      expect(
        await maintenance.db.$count(authAccounts, and(peerMethod, isNull(authAccounts.password))),
      ).toBe(1);
      expect(
        (await maintenance.db.select().from(rooms).where(eq(rooms.gameId, waiting.gameId)))[0]
          ?.invitationDigest,
      ).toBeNull();
      expect(
        (
          await maintenance.db.select().from(guestSessions).where(eq(guestSessions.id, guest.id))
        )[0]!.expiresAt.getTime(),
      ).toBeLessThanOrEqual(Date.now());
      const [retained] = await maintenance.db
        .select()
        .from(games)
        .where(eq(games.id, room.snapshot.gameId));
      expect(retained).toMatchObject({ state: "aborted", ownerUserId: null });
      expect(
        await maintenance.db.$count(
          gameAnalysisSamples,
          eq(gameAnalysisSamples.userId, peer.principal.userId),
        ),
      ).toBe(1);
      await reconcileRestoredDatabase(maintenance, manifest, abortSharedGame);
      expect(
        (await maintenance.db.select().from(games).where(eq(games.id, waiting.gameId)))[0]?.version,
      ).toBe(waiting.version + 1);
      await reconcileRestoredDatabase(
        maintenance,
        {
          ...manifest,
          accounts: [],
          history: [{ userId: peer.principal.userId, gameId: room.snapshot.gameId }],
          credentials: [],
        },
        abortSharedGame,
      );
      expect(await maintenance.db.$count(games, eq(games.id, room.snapshot.gameId))).toBe(0);
      expect(await maintenance.db.$count(gameAnalysisSamples)).toBe(0);
      const mailbox = createTestMailbox();
      const recovered = await harness.createApi({
        auth: (database, events) => createAccountAuth(database, authEnvironment, mailbox, events),
      });
      const signIn = async (password: string) =>
        (
          await harness.post(recovered, "", "/api/auth/sign-in/email", {
            email: peer.email,
            password,
          })
        ).statusCode;
      expect(await signIn(peer.password)).toBe(401);
      expect(
        (
          await harness.post(recovered, "", "/api/auth/request-password-reset", {
            email: peer.email,
          })
        ).statusCode,
      ).toBe(200);
      await expect.poll(() => mailbox.messages.length).toBe(1);
      const token = new URLSearchParams(mailbox.link().hash.slice(1)).get("token");
      const newPassword = "new-recovery-fixture-password";
      expect(
        (await harness.post(recovered, "", "/api/auth/reset-password", { token, newPassword }))
          .statusCode,
      ).toBe(200);
      expect(await signIn(peer.password)).toBe(401);
      expect(await signIn(newPassword)).toBe(200);
    } finally {
      await harness.dispose();
    }
  }, "restore");
});

it("refuses to reconcile an ordinary database", async () => {
  await withEmptyDatabase(async (database) => {
    const manifest = {
      confirm: "reconcile-isolated-restore-v2",
      accounts: [],
      invalidatePasswords: [],
      history: [],
      credentials: [],
      invalidateSessions: true,
    };
    await expect(reconcileRestoredDatabase(database, manifest, abortSharedGame)).rejects.toThrow(
      "RESTORE_RECONCILIATION_REFUSED",
    );
  });
});
