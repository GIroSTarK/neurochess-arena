import { createHash, randomUUID } from "node:crypto";

import {
  authAccounts,
  authRateLimits,
  authSessions,
  authUsers,
  authVerifications,
  games,
} from "@neurochess/database";
import { eq, inArray } from "drizzle-orm";
import { afterEach, beforeEach, expect, it } from "vitest";

import { buildApp } from "../../../apps/api/src/app.js";
import { AccountGameHarness } from "../../../apps/api/test/account-game-helpers.js";
import { integrationDatabase } from "../../database.js";
import { browserClientCookie, TEST_CLIENT_COOKIE, WEB_ORIGIN } from "../environment.js";

import { accountHarness } from "./account-harness.js";

const external = new AccountGameHarness();
const extraIds: string[] = [];
const externalVerificationIds: string[] = [];
let database: ReturnType<typeof integrationDatabase>;
let fixture: ReturnType<typeof accountHarness>;
let app: Awaited<ReturnType<typeof buildApp>>;
beforeEach(async () => {
  database = integrationDatabase();
  fixture = accountHarness(database);
  app = await buildApp({
    readiness: database,
    webOrigin: WEB_ORIGIN,
    auth: fixture.auth,
    beforeRequestLimits: fixture.identifyClient,
  });
  fixture.install(app);
});
afterEach(async () => {
  await app.close();
  await fixture.close();

  if (externalVerificationIds.length) {
    await database.db
      .delete(authVerifications)
      .where(inArray(authVerifications.id, externalVerificationIds.splice(0)));
  }

  if (extraIds.length) {
    await database.db.delete(games).where(inArray(games.ownerUserId, extraIds));
    await database.db.delete(authUsers).where(inArray(authUsers.id, extraIds.splice(0)));
  }

  await external.dispose();
  await database.close();
});
const post = (path: string, payload: object) =>
  app.inject({ method: "POST", url: path, headers: { origin: WEB_ORIGIN }, payload });

it("keeps real invitation limits per browser client even when contexts share loopback", async () => {
  app.post("/rooms/invitations/resolve", async () => ({ status: "ok" }));
  const resolve = (client: string) =>
    app.inject({
      method: "POST",
      url: "/rooms/invitations/resolve",
      headers: { cookie: `${TEST_CLIENT_COOKIE}=${client}`, origin: WEB_ORIGIN },
    });
  const first = randomUUID();
  for (let i = 0; i < 30; i++) expect((await resolve(first)).statusCode).toBe(200);
  expect((await resolve(first)).statusCode).toBe(429);
  expect((await resolve(randomUUID())).statusCode).toBe(200);
  expect((await resolve(first)).statusCode).toBe(429);
  for (let i = 0; i < 30; i++) expect((await resolve("")).statusCode).toBe(200);
  expect((await resolve("malformed")).statusCode).toBe(429);
});

it("shares the registration limit across tabs and isolates new browser participants", async () => {
  const register = ({ name, value }: ReturnType<typeof browserClientCookie>) =>
    app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { cookie: `${name}=${value}`, origin: WEB_ORIGIN },
      payload: { email: `${randomUUID()}@example.com`, password: "registration-fixture" },
    });
  const first = browserClientCookie();
  for (let i = 0; i < 3; i++) expect((await register(first)).statusCode).toBe(200);
  expect((await register(first)).statusCode).toBe(429);
  expect((await register(browserClientCookie())).statusCode).toBe(200);
  expect((await register(first)).statusCode).toBe(429);
});

it("removes the normalized auth rate-limit key and preserves unrelated counters", async () => {
  const { name, value } = browserClientCookie();
  const subnet = createHash("sha256").update(value).digest("hex").slice(0, 8);
  const address = `2001:0db8:${subnet.slice(0, 4)}:${subnet.slice(4)}:0000:0000:0000:0000`;
  const observed = `${address}|/get-session`;
  const unrelated = `${address}|/sign-out`;
  const count = (key: string) => database.db.$count(authRateLimits, eq(authRateLimits.key, key));
  await database.db
    .insert(authRateLimits)
    .values({ key: unrelated, count: 1, lastRequest: Date.now() });

  try {
    const response = await app.inject({
      url: "/api/auth/get-session",
      headers: { cookie: `${name}=${value}` },
    });
    expect(response.statusCode).toBe(200);
    expect(await count(observed)).toBe(1);
    await app.close();
    await fixture.close();
    expect(await count(observed)).toBe(0);
    expect(await count(unrelated)).toBe(1);
  } finally {
    await database.db
      .delete(authRateLimits)
      .where(inArray(authRateLimits.key, [observed, unrelated]));
  }
});

async function existingAccount() {
  const api = await external.createAuthenticatedApi();
  const account = await external.account(api);
  const game = await external.createGame(api, account.cookie);
  const [user] = await database.db
    .select()
    .from(authUsers)
    .where(eq(authUsers.id, account.principal.userId));
  if (!user) throw new Error("Missing external fixture user");

  return { user, game };
}

async function userId(email: string) {
  const [user] = await database.db
    .select({ id: authUsers.id })
    .from(authUsers)
    .where(eq(authUsers.email, email));
  if (!user) throw new Error("Missing created fixture user");

  return user.id;
}

async function oauth(provider: "google" | "github", email: string, cancel: boolean) {
  const start = await post("/api/auth/sign-in/social", { provider });
  expect(start.statusCode).toBe(200);
  const grant = await post("/__test__/oauth", {
    provider,
    email,
    cancel,
    url: start.json<{ url: string }>().url,
  });
  const callback = new URL(grant.json<{ url: string }>().url);
  const cookie = start.cookies.map((value) => `${value.name}=${value.value}`).join("; ");
  const completed = await app.inject({
    url: callback.pathname + callback.search,
    headers: { cookie },
  });
  expect(completed.statusCode).toBe(303);
  expect(completed.headers.location).toBe(
    WEB_ORIGIN + (cancel ? "/?auth=oauth-error&code=AUTH_OAUTH_CANCELLED" : "/?auth=signed-in"),
  );
}

it("preserves another fixture's account and game after reset, duplicate registration and canceled OAuth", async () => {
  const { user, game } = await existingAccount();
  const priorVerification = randomUUID();
  externalVerificationIds.push(priorVerification);
  await database.db.insert(authVerifications).values({
    id: priorVerification,
    identifier: `reset-password:${randomUUID()}`,
    value: user.id,
    expiresAt: new Date(Date.now() + 60_000),
  });
  expect((await post("/api/auth/request-password-reset", { email: user.email })).statusCode).toBe(
    200,
  );
  expect(
    (
      await post("/api/auth/sign-up/email", {
        email: user.email,
        password: "duplicate-fixture-password",
      })
    ).statusCode,
  ).toBe(200);
  await oauth("google", user.email, true);
  await app.close();
  expect(await database.db.$count(authVerifications, eq(authVerifications.value, user.id))).toBe(2);
  await fixture.close();
  expect(await database.db.$count(authUsers, eq(authUsers.id, user.id))).toBe(1);
  expect(await database.db.$count(games, eq(games.id, game.snapshot.gameId))).toBe(1);
  expect(await database.db.$count(authVerifications, eq(authVerifications.value, user.id))).toBe(1);
  expect(
    await database.db.$count(authVerifications, eq(authVerifications.id, priorVerification)),
  ).toBe(1);
});

it("cleans an actually registered user by immutable ID even if its email changes", async () => {
  const { game } = await existingAccount();
  const email = `${randomUUID()}@example.com`;
  expect(
    (await post("/api/auth/sign-up/email", { email, password: "created-fixture-password" }))
      .statusCode,
  ).toBe(200);
  const id = await userId(email);
  extraIds.push(id);
  const [record] = await database.db.select().from(games).where(eq(games.id, game.snapshot.gameId));
  if (!record) throw new Error("Missing fixture game");
  await database.db.insert(games).values({ ...record, id: randomUUID(), ownerUserId: id });
  await database.db
    .update(authUsers)
    .set({ email: `${randomUUID()}@example.com` })
    .where(eq(authUsers.id, id));
  await app.close();
  await fixture.close();
  expect(await database.db.$count(authUsers, eq(authUsers.id, id))).toBe(0);
  expect(await database.db.$count(games, eq(games.ownerUserId, id))).toBe(0);
});

it.each(["google", "github"] as const)(
  "owns new %s accounts but does not acquire ownership through a returning sign-in",
  async (provider) => {
    const { user, game } = await existingAccount();
    const previousSessions = await database.db
      .select({ id: authSessions.id })
      .from(authSessions)
      .where(eq(authSessions.userId, user.id));
    const subject =
      provider === "google"
        ? user.email
        : String(parseInt(createHash("sha256").update(user.email).digest("hex").slice(0, 10), 16));
    await database.db
      .insert(authAccounts)
      .values({ id: randomUUID(), userId: user.id, providerId: provider, accountId: subject });
    await oauth(provider, user.email, false);
    const email = `${randomUUID()}@example.com`;
    await oauth(provider, email, false);
    const created = await userId(email);
    extraIds.push(created);
    await database.db
      .update(authUsers)
      .set({ email: `${randomUUID()}@example.com` })
      .where(eq(authUsers.id, created));
    await app.close();
    await fixture.close();
    expect(await database.db.$count(authUsers, eq(authUsers.id, user.id))).toBe(1);
    expect(await database.db.$count(games, eq(games.id, game.snapshot.gameId))).toBe(1);
    expect(
      await database.db
        .select({ id: authSessions.id })
        .from(authSessions)
        .where(eq(authSessions.userId, user.id)),
    ).toEqual(previousSessions);
    expect(await database.db.$count(authUsers, eq(authUsers.id, created))).toBe(0);
  },
);
