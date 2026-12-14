import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createServer } from "vite";
import { expect, it, vi } from "vitest";

import { applicationDistribution, applicationSourceFiles } from "./application-assets";

vi.mock("node:child_process", { spy: true });

it("serves development notices without building the source archive", async () => {
  const server = await createServer({
    configFile: false,
    envDir: false,
    base: "/arena/",
    plugins: [applicationDistribution()],
    server: { host: "127.0.0.1", port: 0, hmr: false },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    await server.listen();
    const base = server.resolvedUrls!.local[0]!;
    for (const [file, text] of [
      ["licensing.html", "neurochess-arena-source.tar.gz"],
      ["LICENSE.txt", "GNU GENERAL PUBLIC LICENSE"],
      ["THIRD_PARTY_NOTICES.md", "Upstream JavaScript sources"],
    ] as const) {
      const response = await fetch(new URL(file, base));
      expect(await response.text()).toContain(text);
    }
    const tarCalls = () =>
      vi.mocked(execFileSync).mock.calls.filter(([program]) => program === "tar");
    expect(tarCalls()).toHaveLength(0);
    const archive = await fetch(new URL("neurochess-arena-source.tar.gz", base));
    expect(new Uint8Array(await archive.arrayBuffer()).slice(0, 2)).toEqual(
      new Uint8Array([31, 139]),
    );
    expect(tarCalls()).toHaveLength(1);
  } finally {
    await server.close();
  }
});

it("packages build sources without local secrets, dependency trees or test fixtures", () => {
  const root = mkdtempSync(join(tmpdir(), "neurochess-licensing-test-"));
  if (dirname(root) !== tmpdir()) throw new Error("Unexpected temporary source directory");
  try {
    const included = [
      "apps/web/src/main.tsx",
      "apps/web/build.ts",
      "apps/api/src/server.ts",
      "packages/contracts/src/index.ts",
      "packages/config/tsconfig/base.json",
      "packages/database/drizzle/meta/_journal.json",
    ];
    const excluded = [
      "apps/web/.env",
      "apps/api/.env.production",
      "apps/api/src/credentials.json",
      "apps/api/src/private.key",
      "apps/web/dist/assets/app.js",
      "apps/web/node_modules/vendor/index.js",
      "apps/web/src/test/setup.ts",
      "apps/web/src/game.test.tsx",
      "packages/contracts/test-fixtures/private.ts",
    ];
    for (const path of [...included, ...excluded]) {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "source-archive-private-file-canary");
    }
    const names = applicationSourceFiles(root);
    for (const name of included) expect(names).toContain(name);
    for (const name of excluded) expect(names).not.toContain(name);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
