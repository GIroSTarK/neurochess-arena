import { randomInt, randomUUID } from "node:crypto";

import { gameDetailsSchema } from "@neurochess/contracts";
import { authRateLimits, authUsers, createAuthDatabaseAdapter, games } from "@neurochess/database";
import { betterAuth } from "better-auth/minimal";
import { eq, inArray, like } from "drizzle-orm";
import { expect } from "vitest";
import { z } from "zod";

import { authOptions } from "../src/auth/options.js";
import { createAccountAuth } from "../src/auth/service.js";
import type { Principal } from "../src/identity/principal.js";

import { aiMatch } from "./ai-turn-helpers.js";
import { ApiHarness, type TestApi, WEB_ORIGIN } from "./helpers.js";

export interface TestSession {
  readonly cookie: string;
  readonly principal: Principal;
}

export const authEnvironment = {
  BETTER_AUTH_URL: "http://localhost:3001",
  BETTER_AUTH_SECRET: "account-game-test-only-secret-for-real-auth-fixtures",
  WEB_ORIGIN,
};

export class AccountGameHarness extends ApiHarness {
  protected readonly roomIds = new Set<string>();
  private readonly userIds: string[] = [];
  protected readonly ip = `198.19.${randomInt(256)}.${randomInt(1, 255)}`;

  createAuthenticatedApi(options: Parameters<ApiHarness["createApi"]>[0] = {}) {
    return this.createApi({
      ...options,
      auth: (database, events) => createAccountAuth(database, authEnvironment, undefined, events),
    });
  }

  async account(api: TestApi, completeProfile = true) {
    const fixture = betterAuth({
      ...authOptions(authEnvironment),
      database: createAuthDatabaseAdapter(api.database),
      emailAndPassword: { enabled: true, disableSignUp: false },
    });
    const email = `${randomUUID()}@example.com`;
    const password = "fixture-only-account-game-password";
    const response = await fixture.api.signUpEmail({
      body: { name: "", email, password },
      asResponse: true,
    });
    const result = z.object({ user: z.object({ id: z.uuid() }) }).parse(await response.json());
    this.userIds.push(result.user.id);
    await api.database.db
      .update(authUsers)
      .set({ emailVerified: true })
      .where(eq(authUsers.id, result.user.id));
    const cookieOf = (value: Response) =>
      value.headers
        .getSetCookie()
        .map((cookie) => cookie.split(";")[0])
        .join("; ");
    const cookie = cookieOf(response);
    const principal = await createAccountAuth(api.database, authEnvironment).resolve(
      new Headers({ cookie }),
    );
    if (!principal) throw new Error("Account fixture did not authenticate");

    if (completeProfile) {
      const profile = await this.post(api, cookie, "/profile/onboarding", {
        username: `Player_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      });
      expect(profile.statusCode, profile.body).toBe(200);
    }

    return {
      cookie,
      principal,
      email,
      password,
      async anotherSession() {
        const signedIn = await fixture.api.signInEmail({
          body: { email, password },
          asResponse: true,
        });
        const nextCookie = cookieOf(signedIn);
        const nextPrincipal = await createAccountAuth(api.database, authEnvironment).resolve(
          new Headers({ cookie: nextCookie }),
        );
        if (!nextPrincipal) throw new Error("Second session did not authenticate");

        return { cookie: nextCookie, principal: nextPrincipal };
      },
    };
  }

  async createGame(api: TestApi, cookie: string, configuration: object = aiMatch) {
    const response = await this.post(api, cookie, "/games", configuration);
    expect(response.statusCode, response.body).toBe(201);

    return gameDetailsSchema.parse(response.json());
  }

  deleteAccount(api: TestApi, account: TestSession, payload: object = { confirm: true }) {
    return this.postAsAccount(api, account, "/api/auth/delete-account", payload);
  }

  async postAsAccount(
    api: TestApi,
    { cookie, principal }: TestSession,
    url: string,
    payload: object,
  ) {
    if (principal.kind !== "account") throw new Error("Expected account");

    return api.app.inject({
      method: "POST",
      url,
      payload,
      remoteAddress: this.ip,
      headers: { origin: WEB_ORIGIN, cookie, "x-neurochess-expected-account": principal.userId },
    });
  }

  async get(api: TestApi, cookie: string, url: string) {
    return api.app.inject({ url, remoteAddress: this.ip, headers: { cookie } });
  }

  async post(api: TestApi, cookie: string, url: string, payload: object) {
    const response = await api.app.inject({
      method: "POST",
      url,
      payload,
      remoteAddress: this.ip,
      headers: { origin: WEB_ORIGIN, cookie },
    });

    return response;
  }

  protected override async deleteFixtures(db: TestApi["database"]["db"]) {
    // Room seats can reference both guests and accounts, even after owner deletion.
    try {
      if (this.roomIds.size) {
        await db.delete(games).where(inArray(games.id, [...this.roomIds]));
      }
    } finally {
      this.roomIds.clear();
      await super.deleteFixtures(db);
      await db.delete(authRateLimits).where(like(authRateLimits.key, `${this.ip}|%`));

      if (this.userIds.length) {
        await db.delete(games).where(inArray(games.ownerUserId, this.userIds));
        await db.delete(authUsers).where(inArray(authUsers.id, this.userIds.splice(0)));
      }
    }
  }
}
