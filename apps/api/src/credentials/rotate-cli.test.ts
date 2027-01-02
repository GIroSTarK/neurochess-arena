import { execFile, type ExecFileException } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const canary = "secret-canary-never-print";
const cli = new URL("./rotate-cli.ts", import.meta.url);

function runCli(args: string[]) {
  return new Promise<{ status: ExecFileException["code"]; stdout: string; stderr: string }>(
    (resolve) => {
      execFile(
        process.execPath,
        ["--import", "tsx", ...args],
        {
          env: { ...process.env, DATABASE_URL: canary },
          encoding: "utf8",
          timeout: 10_000,
          windowsHide: true,
        },
        (error, stdout, stderr) => resolve({ status: error?.code, stdout, stderr }),
      );
    },
  );
}

it("returns only a fixed failure for malformed secret files and arguments", async () => {
  const directory = await mkdtemp(join(tmpdir(), "neurochess-rotation-"));
  const file = join(directory, "keys.json");

  try {
    await writeFile(file, `{"old":"${canary}`, { mode: 0o600 });
    const inputs = [["rotate", file], [canary], ["rotate", file, canary]];
    const results = await Promise.all(inputs.map((args) => runCli([fileURLToPath(cli), ...args])));

    for (const result of results) {
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe('{"event":"credential_maintenance","status":"failure"}\n');
      expect(result.stderr).not.toContain(canary);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("does not expose uncaught database-client errors outside the promise boundary", async () => {
  const result = await runCli([
    "--input-type=module",
    "-e",
    `await import(${JSON.stringify(cli.href)}); throw new Error(${JSON.stringify(canary)});`,
  ]);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).not.toContain(canary);
  expect(result.stderr.trim().split("\n")).toEqual([
    '{"event":"credential_maintenance","status":"failure"}',
    '{"event":"credential_maintenance","status":"failure"}',
  ]);
});
