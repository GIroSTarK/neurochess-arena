import { randomUUID } from "node:crypto";

import { authSessionResponseSchema } from "@neurochess/contracts";
import { type APIRequestContext, expect } from "@playwright/test";

import { API_ORIGIN, WEB_ORIGIN } from "../environment";

export async function accountWriteHeaders(request: APIRequestContext) {
  const response = await request.get(API_ORIGIN + "/api/auth/get-session");
  const session = authSessionResponseSchema.parse(await response.json());
  if (!session) throw new Error("Expected a signed-in account");

  return { origin: WEB_ORIGIN, "x-neurochess-expected-account": session.user.id };
}

export async function createAccount(
  request: APIRequestContext,
  { completeProfile = true }: { completeProfile?: boolean } = {},
) {
  const email = `${randomUUID()}@example.com`;
  const password = "browser account fixture 🌙";
  const headers = { origin: WEB_ORIGIN };
  expect(
    (
      await request.post(API_ORIGIN + "/api/auth/sign-up/email", {
        headers,
        data: { email, password },
      })
    ).ok(),
  ).toBe(true);
  let link = "";
  await expect
    .poll(async () => {
      const response = await request.post(API_ORIGIN + "/__test__/mail", {
        data: { email, kind: "verification" },
      });
      const body = (await response.json()) as { link: string | null };
      link = body.link ?? "";

      return Boolean(link);
    })
    .toBe(true);
  const verification = await request.get(link, { maxRedirects: 0 });
  expect(verification.status()).toBe(303);
  expect(verification.headers().location === WEB_ORIGIN + "/?auth=email-verified").toBe(true);
  expect(
    (
      await request.post(API_ORIGIN + "/api/auth/sign-in/email", {
        headers,
        data: { email, password },
      })
    ).ok(),
  ).toBe(true);
  const username = "Player_" + randomUUID().slice(0, 8);

  if (completeProfile) {
    expect(
      (
        await request.post(API_ORIGIN + "/profile/onboarding", { headers, data: { username } })
      ).ok(),
    ).toBe(true);
  }

  return { email, password, username };
}
