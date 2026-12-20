import { describe, expect, it } from "vitest";

import { createWebI18n } from "../i18n";

import { aiRequestMessage, providerFailureMessage } from "./ai-messages";

describe("AI messages", () => {
  it("localizes provider errors and missing seat keys", () => {
    const t = createWebI18n().t;
    for (const code of ["provider_auth", "provider_quota", "provider_timeout"] as const) {
      const message = providerFailureMessage({ code }, t);
      expect(message).not.toContain("provider.");
      expect(message).not.toBe(code);
    }
    expect(aiRequestMessage("AI_KEY_REQUIRED", t)).toBe(
      "Re-enter the API key for this seat to continue.",
    );
  });
});
