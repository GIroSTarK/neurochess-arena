import { resolve } from "node:path";

import { expect, it, vi } from "vitest";

import { integrationShards, integrationTargets } from "./integration-shards.js";

it("assigns every file once across runners with different roots and discovery order", () => {
  const paths = [
    "apps/api/test/email-auth",
    "apps/api/test/room-realtime",
    "apps/api/test/lifecycle",
    "test/browser/server/lifecycle",
    "packages/database/test/profiles",
    "apps/api/test/profiles",
    "apps/api/test/future-suite",
  ];
  const group = (root: string, names: string[]) =>
    integrationShards(
      names.map((name) => ({ name, moduleId: resolve(root, name + ".integration.test.ts") })),
      root,
      3,
    ).map((files) => files.map((file) => file.name));

  const shards = group(resolve("first"), paths);
  expect(group(resolve("second"), paths.toReversed())).toEqual(shards);
  expect(shards.flat().sort()).toEqual(paths.toSorted());
  expect(
    shards.map((shard) => shard.filter((path) => paths.slice(0, 3).includes(path)).length),
  ).toEqual([1, 1, 1]);
});

const primary = "postgresql://127.0.0.1:5433/neurochess_test";

it("uses three distinct loopback bindings for the active test Compose project", async () => {
  const targets = await integrationTargets(primary, primary, async (service, index) =>
    service === "postgres-test" ? "127.0.0.1:5433" : `127.0.0.1:${15500 + index}`,
  );
  expect(targets.map((target) => new URL(target).port)).toEqual(["5433", "15501", "15502"]);
  expect(targets.every((target) => new URL(target).pathname === "/neurochess_test")).toBe(true);
});

it.each([
  "postgresql://db.example.test:5433/neurochess_test",
  "postgresql://127.0.0.1:5433/custom_test",
  "postgresql://custom@127.0.0.1:5433/neurochess_test",
  primary + "?sslmode=require",
])("uses only the configured database outside the standard Compose setup (%#)", async (url) => {
  const lookup = vi.fn<() => Promise<string>>();
  expect(await integrationTargets(url, primary, lookup)).toEqual([url]);
  expect(lookup).not.toHaveBeenCalled();
});

it.each([
  ["127.0.0.1:5434", "127.0.0.1:5551", "127.0.0.1:5552"],
  ["127.0.0.1:5433", "127.0.0.1:5433", "127.0.0.1:5552"],
  ["127.0.0.1:5433", "127.0.0.1:5551", "127.0.0.1:5551"],
  ["127.0.0.1:5433", "0.0.0.0:5551", "127.0.0.1:5552"],
  ["127.0.0.1:5433", "127.0.0.1:99999", "127.0.0.1:5552"],
  ["127.0.0.1:5433", "127.0.0.1:5551", ""],
])(
  "never runs concurrent shards for unavailable or ambiguous bindings (%#)",
  async (main, a, b) => {
    const targets = await integrationTargets(primary, primary, async (service, index) => {
      if (service === "postgres-test") return main;
      if (index === 1) return a;
      if (!b) throw new Error("Compose service unavailable");

      return b;
    });
    expect(targets).toEqual([primary]);
  },
);
