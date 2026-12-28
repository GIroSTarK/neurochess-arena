import { describe, expect, it } from "vitest";

import {
  authRegistrationRequestSchema,
  authResetPasswordRequestSchema,
  authSignInRequestSchema,
} from "./auth.js";

describe("password length in Unicode code points", () => {
  const email = "user@example.com";

  it.each([
    ["ASCII", "aa"],
    ["surrogate pairs", "😀😀"],
    ["combining marks", "e\u0301"],
  ])("enforces each operation's inclusive bounds for %s", (_, pair) => {
    for (const [password, canSet, canSignIn] of [
      ["", false, false],
      ["a", false, true],
      [pair.repeat(5) + "a", false, true],
      [pair.repeat(6), true, true],
      [pair.repeat(64), true, true],
      [pair.repeat(64) + "a", false, false],
    ] as const) {
      expect(authRegistrationRequestSchema.safeParse({ email, password }).success).toBe(canSet);
      expect(
        authResetPasswordRequestSchema.safeParse({ token: "test", newPassword: password }).success,
      ).toBe(canSet);
      expect(authSignInRequestSchema.safeParse({ email, password }).success).toBe(canSignIn);
    }
  });
});
