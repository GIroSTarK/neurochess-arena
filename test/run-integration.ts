import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv, promisify } from "node:util";

import { parseTestDatabaseUrl, testDatabaseUrl } from "./database.js";
import { integrationTargets } from "./integration-shards.js";

const env = { ...process.env };
const exec = promisify(execFile);
async function docker(args: string[]) {
  const { stdout } = await exec("docker", args, { windowsHide: true, timeout: 5_000, env });

  return stdout.trim();
}

const primary = testDatabaseUrl();
const fixture = parseEnv(readFileSync(new URL("../.env.example", import.meta.url), "utf8"));
const template = parseTestDatabaseUrl(fixture.TEST_DATABASE_URL);
let targets = [primary];

if (!env.DOCKER_HOST) {
  const endpoint = await docker([
    "context",
    "inspect",
    "--format",
    "{{.Endpoints.docker.Host}}",
  ]).catch(() => "");

  if (/^(unix|npipe):\/\//.test(endpoint)) {
    targets = await integrationTargets(primary, template, (service, index) =>
      docker(["compose", "--profile", "test", "port", "--index", String(index), service, "5432"]),
    );
  }
}

console.log(`Running integration tests on ${targets.length} PostgreSQL server(s)`);
const results = await Promise.allSettled(
  targets.map(async (url, index) => {
    const args = [
      resolve("node_modules/vitest/vitest.mjs"),
      "run",
      "--config",
      "vitest.integration.config.ts",
    ];

    if (targets.length > 1) {
      // Each coordinator has its own database and must not overwrite a shared Vitest cache.
      args.push("--no-cache", `--shard=${index + 1}/${targets.length}`);
    }

    const child = spawn(process.execPath, args, {
      env: { ...env, TEST_DATABASE_URL: url },
      stdio: "inherit",
      windowsHide: true,
    });
    await once(child, "close");
    if (child.exitCode !== 0) throw new Error("Integration tests failed");
  }),
);

for (const [index, result] of results.entries()) {
  if (result.status === "rejected") {
    console.error(`Integration group ${index + 1} failed`);
    process.exitCode = 1;
  }
}
