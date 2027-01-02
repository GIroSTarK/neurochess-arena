import { describe, expect, it } from "vitest";

import { parseTestDatabaseUrl } from "../../../test/database.js";

describe("integration database safety", () => {
  it("accepts only explicitly configured disposable test databases", () => {
    const url = "postgresql://example:placeholder@localhost:5433/neurochess_test";
    expect(parseTestDatabaseUrl(url)).toBe(url);
  });

  it.each([
    { name: "undefined URL", url: undefined },
    { name: "empty URL", url: "" },
    { name: "database without test suffix", url: "postgresql://localhost/neurochess" },
    { name: "missing database prefix", url: "postgresql://localhost/_test" },
    { name: "mixed case prefix", url: "postgresql://localhost/Arena_test" },
    { name: "hyphen in prefix", url: "postgresql://localhost/arena-local_test" },
    { name: "non-PostgreSQL protocol", url: "https://localhost/neurochess_test" },
    {
      name: "connection-level options",
      url: "postgresql://localhost/neurochess_test?options=-csearch_path=public",
    },
    { name: "secret canary", url: "canary-secret" },
  ])("rejects unsafe test database configuration: $name", ({ url }) => {
    expect(() => parseTestDatabaseUrl(url)).toThrow("TEST_DATABASE_URL");

    try {
      parseTestDatabaseUrl(url);
    } catch (error) {
      expect((error as Error).message).not.toContain("canary-secret");
    }
  });
});
