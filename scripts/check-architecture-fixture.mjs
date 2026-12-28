import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

import { checkWebModules } from "./web-architecture-fixtures.mjs";

const dependencyCruiserDirectory = resolve("node_modules", "dependency-cruiser");
const { bin } = JSON.parse(
  readFileSync(resolve(dependencyCruiserDirectory, "package.json"), "utf8"),
);
const executable = resolve(dependencyCruiserDirectory, bin.depcruise);
const webProductionFixtures = [
  { path: "apps/web/src/forbidden-node-import.ts", rule: "web-production-no-node-builtins" },
  { path: "apps/web/src/forbidden-pg-import.ts", rule: "web-production-no-server-libraries" },
  { path: "apps/web/src/forbidden-fastify-import.ts", rule: "web-production-no-server-libraries" },
  {
    path: "apps/web/src/forbidden-test-helper-import.ts",
    rule: "web-production-no-test-helpers",
    target: "test-fixtures/architecture/apps/web/test/allowed-server-imports.ts",
  },
  { path: "apps/web/src/forbidden-client-source.ts", rule: "web-client-via-workspace" },
  { path: "apps/web/src/forbidden-test-file-import.ts", rule: "web-production-no-test-helpers" },
  { path: "apps/web/src/forbidden-tsx-test-import.ts", rule: "web-production-no-test-helpers" },
  { path: "apps/web/src/forbidden-root-test-support.ts", rule: "web-production-no-test-helpers" },
  {
    path: "apps/web/src/forbidden-package-test-support.ts",
    rule: "web-production-no-test-helpers",
  },
].map((fixture) => ({ ...fixture, exclusive: true }));
const backendFixtures = [
  { path: "apps/api/src/forbidden-scripted-adapter.ts", rule: "api-production-no-test-helpers" },
  { path: "apps/api/src/forbidden-api-helper.ts", rule: "api-production-no-test-helpers" },
  { path: "apps/api/src/forbidden-colocated-test.ts", rule: "api-production-no-test-helpers" },
  { path: "apps/api/src/forbidden-root-test-support.ts", rule: "api-production-no-test-helpers" },
  {
    path: "apps/api/src/forbidden-package-test-support.ts",
    rule: "api-production-no-test-helpers",
  },
  {
    path: "apps/api/forbidden-contracts-internal-import.ts",
    rule: "contracts-public-entrypoint-only",
  },
  {
    path: "apps/api/forbidden-database-internal-import.ts",
    rule: "database-public-entrypoint-only",
  },
].map((fixture) => ({ ...fixture, exclusive: true }));
const fixtures = [
  ...webProductionFixtures,
  ...backendFixtures,
  { path: "apps/web/src/forbidden-story-import.ts", rule: "web-production-no-stories" },
  ...["board", "ui", "analysis"].flatMap((layer) =>
    ["index", "sandbox"].map((entry) => ({
      path: `apps/web/src/${layer}/forbidden-client-transport.ts`,
      rule: "web-no-client-transport",
      target: `packages/client/src/${entry}.ts`,
    })),
  ),
  {
    path: "apps/web/src/analysis/forbidden-engine-import.ts",
    rule: "stockfish-only-as-worker-asset",
  },
  { path: "apps/web/forbidden-database-import.ts", rule: "web-no-server-infrastructure" },
  { path: "apps/web/forbidden-engine-import.ts", rule: "chess-engine-is-encapsulated" },
  { path: "apps/api/forbidden-chess-internal-import.ts", rule: "chess-public-entrypoint-only" },
  {
    path: "apps/web/src/ai/forbidden-sandbox-import.ts",
    rule: "client-sandbox-entrypoint-restricted",
  },
  {
    path: "apps/web/src/ai/forbidden-dynamic-client.ts",
    rule: "web-client-dynamic-import-only-identity",
    target: "packages/client/src/index.ts",
  },
  {
    path: "packages/client/src/forbidden-sandbox-import.test.ts",
    rule: "client-sandbox-entrypoint-restricted",
  },
  { path: "packages/client/forbidden-api-import.ts", rule: "client-only-contracts" },
  { path: "packages/client/forbidden-database-import.ts", rule: "client-only-contracts" },
  { path: "packages/client/forbidden-react-import.ts", rule: "client-only-contracts" },
  {
    path: "packages/client/src/forbidden-vitest-import.ts",
    rule: "client-production-no-test-helpers",
  },
  { path: "packages/client/src/presentation.ts", rule: "client-presentation-no-transport" },
  { path: "apps/web/forbidden-client-import.ts", rule: "client-public-entrypoints-only" },
  { path: "packages/chess/forbidden-fastify-import.ts", rule: "shared-leaves-no-infrastructure" },
  {
    path: "packages/contracts/forbidden-drizzle-import.ts",
    rule: "shared-leaves-no-infrastructure",
  },
  { path: "packages/chess/forbidden-node-import.ts", rule: "shared-leaves-no-node-builtins" },
  { path: "packages/chess/forbidden-contracts-import.ts", rule: "chess-remains-a-leaf" },
  { path: "packages/contracts/forbidden-chess-import.ts", rule: "contracts-remain-a-leaf" },
  {
    path: "packages/chess/src/forbidden-fixture-import.ts",
    rule: "chess-production-no-test-helpers",
  },
].map((fixture) => ({ ...fixture, path: `test-fixtures/architecture/${fixture.path}` }));
const allowedFixtures = [
  "apps/api/src/allowed-infrastructure.test.ts",
  "apps/api/test/allowed-infrastructure.ts",
  "apps/web/allowed-server-imports.config.ts",
  "apps/web/src/allowed-server-imports.test.ts",
  "apps/web/src/allowed-component.test.tsx",
  "apps/web/src/allowed-component.stories.tsx",
  "apps/web/src/identity/allowed-dynamic-client.ts",
  "apps/web/src/board/allowed-client-presentation.ts",
  "apps/web/src/sandbox/adapter.ts",
  "packages/client/src/allowed-vitest-import.test.ts",
  "apps/web/test/allowed-server-imports.ts",
  "scripts/check-architecture-fixture.mjs",
].map((path) => `test-fixtures/architecture/${path}`);
function cruise(paths) {
  const result = spawnSync(
    process.execPath,
    [executable, "--config", "dependency-cruiser.config.mjs", "--output-type", "json", ...paths],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;

  if (result.error !== undefined) {
    throw result.error;
  }

  if (result.status === null || result.stdout.trim() === "") {
    process.stderr.write(output);
    throw new Error("The architecture fixture check did not produce a report.");
  }

  // The JSON reporter reports violations in its summary, not in its exit status.
  return JSON.parse(result.stdout);
}

const report = cruise([...fixtures.map((fixture) => fixture.path), ...allowedFixtures]);
if (report.summary.error === 0) {
  throw new Error("The deliberately invalid architecture fixtures were not rejected.");
}
for (const fixture of fixtures) {
  const violations = report.summary.violations.filter(
    (violation) => violation.from === fixture.path,
  );
  if (
    !violations.some(
      (violation) =>
        violation.rule.name === fixture.rule &&
        (!fixture.target || violation.to === fixture.target),
    ) ||
    (fixture.exclusive && violations.some((violation) => violation.rule.name !== fixture.rule))
  ) {
    process.stderr.write(JSON.stringify(report.summary.violations, null, 2));
    throw new Error(
      `Architecture fixture ${fixture.path} must be rejected ${fixture.exclusive ? "only " : ""}by ${fixture.rule}.`,
    );
  }
}

for (const path of allowedFixtures) {
  if (report.summary.violations.some((violation) => violation.from === path)) {
    process.stderr.write(JSON.stringify(report.summary.violations, null, 2));
    throw new Error(`Allowed architecture fixture ${path} was rejected.`);
  }
}

// Synthetic source paths let us check the real ESLint globs before any web screens exist.
const eslint = new ESLint({ overrideConfig: tseslint.configs.disableTypeChecked });
const importCases = [
  ["identity", 'import { createClient } from "@neurochess/client"; void createClient;', true],
  ["ai", 'import { ApiFailure } from "@neurochess/client"; void ApiFailure;', true],
  ["rooms", 'import { RoomFailure } from "@neurochess/client"; void RoomFailure;', true],
  ["game", 'export type { GameCommandApi } from "@neurochess/client";', true],
  ["ai", 'import { createClient } from "@neurochess/client"; void createClient;', false],
  ["rooms", 'import { createClient as make } from "@neurochess/client"; void make;', false],
  ["game", 'import * as client from "@neurochess/client"; void client;', false],
  ["account", 'export { createClient as make } from "@neurochess/client";', false],
  ["credentials", 'export * from "@neurochess/client";', false],
  ["analysis", 'import { replayPositions as replay } from "@neurochess/chess"; void replay;', true],
  ["analysis", 'import { createGame as create } from "@neurochess/chess"; void create;', false],
  ["analysis", 'export { restoreGame as replay } from "@neurochess/chess";', false],
  ["analysis", 'import * as chess from "@neurochess/chess"; void chess;', false],
  ["analysis", 'export * from "@neurochess/chess";', false],
  ["analysis", 'export type { ChessGame } from "@neurochess/chess";', false],
];
const compositionCases = [
  ["main.tsx", 'import "./configure-zod";\nimport "./styles.css";', true],
  ["main.tsx", 'import "./app";\nimport "./configure-zod";', false],
  ["main.tsx", 'import "./app";', false],
  ["identity/index.ts", 'export type { NeurochessClient } from "@neurochess/client";', true],
  ["identity/index.ts", 'export { createClient as make } from "@neurochess/client";', false],
  ["identity/index.ts", 'export * from "@neurochess/client";', false],
  [
    "identity/index.ts",
    'import { createClient } from "@neurochess/client"; export const make = createClient;',
    false,
  ],
  [
    "identity/index.ts",
    'import * as client from "@neurochess/client"; export default client.createClient;',
    false,
  ],
  [
    "identity/index.ts",
    'import { createClient as make } from "@neurochess/client"; export { make };',
    false,
  ],
  [
    "identity/index.ts",
    'import { createClient } from "@neurochess/client"; export default createClient;',
    false,
  ],
  [
    "identity/index.ts",
    'import { createClient } from "@neurochess/client"; export const open = () => createClient();',
    true,
  ],
];
async function checkLint(path, statement, expected) {
  const filePath = `apps/web/src/${path}`;
  const [result] = await eslint.lintText(statement, { filePath });
  assert.deepEqual(
    result.messages.map(({ ruleId }) => ruleId),
    expected,
    `${path}: ${statement}`,
  );
}
for (const [owner, statement, allowed] of importCases) {
  await checkLint(`${owner}/probe.ts`, statement, allowed ? [] : ["no-restricted-imports"]);
}
for (const [path, statement, allowed] of compositionCases) {
  const rule = path === "main.tsx" ? "no-restricted-syntax" : "web/private-client-factory";
  await checkLint(path, statement, allowed ? [] : [rule]);
}

const webCases = checkWebModules(cruise);
process.stdout.write(
  `Verified ${fixtures.length} forbidden and ${allowedFixtures.length} allowed imports, plus ${webCases} browser module and ${importCases.length + compositionCases.length} ESLint cases.\n`,
);
