import { getAuthTables } from "better-auth/db";
import { expect, it } from "vitest";

import { auth } from "./auth-schema.config.js";

it("keeps the provider and subject unique when regenerating accounts", () => {
  expect(getAuthTables(auth.options).account?.indexes ?? []).toContainEqual({
    name: "account_provider_subject_unique",
    fields: ["providerId", "accountId"],
    unique: true,
  });
});
