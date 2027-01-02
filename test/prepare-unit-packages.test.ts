import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import preparePackages from "./prepare-unit-packages.js";

it("stops unit tests when the compiler exits without building the packages", () => {
  const root = mkdtempSync(join(tmpdir(), "neurochess-unit-build-"));

  try {
    const bin = join(root, "node_modules/@neurochess/tsc/bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "tsc"), "process.exit(1)");
    const project = { config: { root }, onTestsRerun: () => undefined };
    expect(() => preparePackages(project)).toThrow(expect.objectContaining({ status: 1 }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
