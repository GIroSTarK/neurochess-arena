import { deepStrictEqual } from "node:assert/strict";
import { globSync } from "node:fs";
import { relative } from "node:path";

import { createVitest } from "vitest/node";

const expected = globSync("**/*.test.{ts,tsx}", {
  exclude: ["**/node_modules/**", "**/dist/**", "coverage/**", "test-fixtures/**"],
});
const discovered: string[] = [];
for (const config of [
  "vitest.config.ts",
  "vitest.integration.config.ts",
  "vitest.recovery.config.ts",
]) {
  const runner = await createVitest({ config, watch: false, cache: false });
  try {
    for (const { moduleId } of await runner.globTestSpecifications()) {
      discovered.push(relative(process.cwd(), moduleId));
    }
  } finally {
    await runner.close();
  }
}
deepStrictEqual(
  discovered.sort(),
  expected.sort(),
  "Every test file must belong to exactly one Vitest project",
);
console.log(`Verified discovery of ${expected.length} Vitest files.`);
