import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "vite";
import { describe, expect, it, vi } from "vitest";

import { readSandboxFlag } from "./vite.config";

it("uses only the API's root .env and process override for Sandbox", () => {
  const directory = mkdtempSync(join(tmpdir(), "neurochess-env-"));
  try {
    vi.stubEnv("SANDBOX_ENABLED", undefined);
    writeFileSync(join(directory, ".env.local"), "SANDBOX_ENABLED=true");
    writeFileSync(join(directory, ".env.production"), "SANDBOX_ENABLED=true");
    expect(readSandboxFlag(directory)).toBe("false");
    writeFileSync(join(directory, ".env"), "SANDBOX_ENABLED=false");
    expect(readSandboxFlag(directory)).toBe("false");
    writeFileSync(join(directory, ".env"), "SANDBOX_ENABLED=true");
    expect(readSandboxFlag(directory)).toBe("true");
    vi.stubEnv("SANDBOX_ENABLED", "false");
    expect(readSandboxFlag(directory)).toBe("false");
    vi.stubEnv("SANDBOX_ENABLED", "invalid");
    expect(() => readSandboxFlag(directory)).toThrow("INVALID_WEB_ENVIRONMENT");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function productionChunks(sandboxEnabled: boolean, nodeEnv: "production" | "development") {
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.stubEnv("SANDBOX_ENABLED", String(sandboxEnabled));
  vi.stubEnv("VITE_API_BASE_URL", "http://localhost:3001");
  const result = await build({
    root: fileURLToPath(new URL(".", import.meta.url)),
    configFile: fileURLToPath(new URL("./vite.config.ts", import.meta.url)),
    mode: "production",
    logLevel: "silent",
    build: { write: false },
  });
  if (Array.isArray(result) || !("output" in result)) {
    throw new Error("Expected a single web build");
  }
  return result.output.filter((item) => item.type === "chunk");
}

const sandboxModules = /\/apps\/web\/src\/(sandbox\/|api\/sandbox-client\.ts$)/;

describe.each(["production", "development"] as const)(
  "production bundles with NODE_ENV=%s",
  (nodeEnv) => {
    it("excludes disabled Sandbox while retaining startup validation", async () => {
      const chunks = await productionChunks(false, nodeEnv);
      const modules = chunks.flatMap((chunk) => chunk.moduleIds);
      expect(modules.filter((id) => sandboxModules.test(id))).toEqual([]);
      expect(modules.filter((id) => id.includes("/test/e2e/"))).toEqual([]);
      expect(
        modules.filter((id) => /\/apps\/web\/src\/(setup|arena\/setup)\//.test(id)),
      ).not.toEqual([]);
      expect(modules.some((id) => id.endsWith("/app/env.ts"))).toBe(true);
      for (const name of ["transport/http", "game-validation"]) {
        expect(
          modules.some(
            (id) =>
              id.endsWith("/packages/client/dist/" + name + ".js") ||
              id.endsWith("/packages/client/src/" + name + ".ts"),
          ),
        ).toBe(true);
      }
      expect(modules.some((id) => id.endsWith("/gameplay/archive.ts"))).toBe(true);
      expect(modules.some((id) => id.includes("/node_modules/zod/"))).toBe(true);
    });

    it("loads enabled Sandbox through a separate dynamic entry", async () => {
      const chunks = await productionChunks(true, nodeEnv);
      expect(
        chunks.flatMap((chunk) => chunk.moduleIds).filter((id) => id.includes("/test/e2e/")),
      ).toEqual([]);
      const entry = chunks.find((chunk) => chunk.isEntry)!;
      expect(
        chunks
          .flatMap((chunk) => chunk.moduleIds)
          .filter((id) => /\/apps\/web\/src\/(setup|arena\/setup)\//.test(id)),
      ).not.toEqual([]);
      const sandbox = chunks.find((chunk) =>
        chunk.facadeModuleId?.endsWith("/sandbox/sandbox-route.tsx"),
      )!;
      expect(sandbox).toBeDefined();
      expect(sandbox.isDynamicEntry).toBe(true);
      expect(entry.dynamicImports).toContain(sandbox.fileName);

      const eagerChunks = new Set([entry.fileName]);
      for (const fileName of eagerChunks) {
        const chunk = chunks.find((item) => item.fileName === fileName)!;
        for (const dependency of chunk.imports) eagerChunks.add(dependency);
      }
      const eagerModules = chunks
        .filter((chunk) => eagerChunks.has(chunk.fileName))
        .flatMap((chunk) => chunk.moduleIds);
      expect(eagerModules.filter((id) => sandboxModules.test(id))).toEqual([]);
      expect(eagerModules.some((id) => id.endsWith("/gameplay/archive.ts"))).toBe(true);
      for (const path of [
        "/sandbox/route-data.ts",
        "/sandbox/controller.ts",
        "/sandbox/recovery.ts",
        "/api/sandbox-client.ts",
        "/board/chessboard.tsx",
      ]) {
        expect(chunks.some((chunk) => chunk.moduleIds.some((id) => id.endsWith(path)))).toBe(true);
      }
    });
  },
);
