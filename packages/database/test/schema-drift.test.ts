import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

it("generates no pending SQL from the last committed snapshot", () => {
  const directory = mkdtempSync(join(tmpdir(), "neurochess-drizzle-"));

  try {
    const out = join(directory, "drizzle");
    cpSync(path("../drizzle"), out, { recursive: true });
    const files = readdirSync(out);
    const result = spawnSync(
      process.execPath,
      [
        path("../../../node_modules/drizzle-kit/bin.cjs"),
        "generate",
        "--dialect=postgresql",
        "--schema=" + path("../src/schema/index.ts").replaceAll("\\", "/"),
        "--out=drizzle",
        "--name=drift_check",
      ],
      {
        cwd: directory,
        encoding: "utf8",
        windowsHide: true,
        timeout: 60_000,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.error, output).toBeUndefined();
    expect(result.status, output).toBe(0);
    expect(readdirSync(out), output).toEqual(files);
    expect(result.stdout).toContain("No schema changes");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 75_000);
