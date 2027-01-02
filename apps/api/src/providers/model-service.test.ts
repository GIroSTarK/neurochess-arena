import { randomUUID } from "node:crypto";

import { expect, it, vi } from "vitest";

import { createProviderModelService } from "./model-service.js";

it("rechecks the session in the same transaction as standalone credential lookup", async () => {
  const principal = { kind: "account" as const, userId: randomUUID(), sessionId: randomUUID() };
  const credentialId = randomUUID();
  const calls: string[] = [];
  const discover = createProviderModelService(
    {
      write(action) {
        let active = true;

        return action({
          getGuest: vi.fn(),
          lockGuest: vi.fn(),
          lockAccount: async () => {
            calls.push("lock");
          },
          hasAccountSession: async () => {
            calls.push("session");

            return active;
          },
          getAccountUsername: async () => "Player",
          getProviderCredential: async () => {
            calls.push("credential");
            active = false;

            return undefined;
          },
        });
      },
    },
    { aiAdapters: {}, credentialCipher: { decrypt: vi.fn() } },
  );

  await expect(
    discover(principal, "openai", {
      credentialId,
      credentialGeneration: randomUUID(),
      signal: new AbortController().signal,
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(calls).toEqual(["lock", "session", "credential", "session"]);
});
