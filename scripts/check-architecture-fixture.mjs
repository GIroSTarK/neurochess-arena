import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const dependencyCruiserDirectory = resolve("node_modules", "dependency-cruiser");
const { bin } = JSON.parse(
  readFileSync(resolve(dependencyCruiserDirectory, "package.json"), "utf8"),
);
const executable = resolve(dependencyCruiserDirectory, bin.depcruise);
const webProductionFixtures = [
  { path: "apps/web/src/forbidden-node-import.ts", rule: "web-production-no-node-builtins" },
  { path: "apps/web/src/forbidden-pg-import.ts", rule: "web-production-no-server-libraries" },
  { path: "apps/web/src/forbidden-fastify-import.ts", rule: "web-production-no-server-libraries" },
  { path: "apps/web/src/forbidden-test-helper-import.ts", rule: "web-production-no-test-helpers" },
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
    path: "scripts/monitoring/forbidden-test-support.ts",
    rule: "operations-production-no-test-helpers",
  },
  {
    path: "scripts/recovery/forbidden-api-helper.ts",
    rule: "operations-production-no-test-helpers",
  },
  {
    path: "scripts/recovery/forbidden-colocated-test.ts",
    rule: "operations-production-no-test-helpers",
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
  ...["board", "ui", "analysis"].flatMap((layer) =>
    ["index", "compat"].map((entry) => ({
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
  { path: "apps/web/src/ai/forbidden-compat-import.ts", rule: "client-compat-only-sandbox" },
  {
    path: "packages/client/src/forbidden-compat-import.test.ts",
    rule: "client-compat-only-sandbox",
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
  "apps/web/src/board/allowed-client-presentation.ts",
  "packages/client/src/allowed-vitest-import.test.ts",
  "apps/web/src/test/allowed-server-imports.ts",
  "scripts/monitoring/allowed-package-imports.ts",
  "scripts/recovery/allowed-package-imports.ts",
  "scripts/deployment-smoke.mjs",
  "scripts/check-architecture-fixture.mjs",
].map((path) => `test-fixtures/architecture/${path}`);
const result = spawnSync(
  process.execPath,
  [
    executable,
    "--config",
    "dependency-cruiser.config.mjs",
    "--output-type",
    "json",
    ...fixtures.map((fixture) => fixture.path),
    ...allowedFixtures,
  ],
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
const report = JSON.parse(result.stdout);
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

process.stdout.write(
  `All ${fixtures.length} architecture guard fixtures were rejected as expected; ${allowedFixtures.length} allowed fixtures passed.\n`,
);
