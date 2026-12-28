import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, posix } from "node:path";

// Keep expectations independent of the generated dependency-cruiser rules.
const publicImports = {
  app: ["identity", "ui", "i18n", "account", "credentials", "history", "game", "ai", "rooms"],
  identity: [],
  account: ["identity", "ui", "i18n"],
  credentials: ["identity", "ui", "i18n"],
  history: ["identity", "ui", "i18n"],
  ai: ["identity", "credentials", "game", "ui", "i18n"],
  rooms: ["identity", "game", "ui", "i18n"],
  game: ["board", "analysis", "ui", "i18n"],
  board: ["ui", "i18n"],
  analysis: ["ui", "i18n"],
  ui: ["i18n"],
  i18n: [],
  sandbox: ["game", "ui", "i18n"],
};
const lazy = {
  app: ["account", "credentials", "history", "game", "ai", "rooms"],
  game: ["analysis"],
};
const probes = {
  static: (target) => `import "../${target}";`,
  dynamic: (target) => `void import("../${target}");`,
  type: (target) => `import type { Item as ${target}Item } from "../${target}";`,
};

const cases = {
  "main.tsx": [
    'import "./configure-zod"; import "./styles.css"; import "./app"; import.meta.glob("./sandbox/routes.ts", { eager: true, import: "default" });',
  ],
  "configure-zod.ts": ['import { z } from "zod"; z.config({ jitless: true });'],
  "app/eager.ts": ['export * from "../rooms";', "web-app-lazy"],
  "app/types.ts": ['export type { Item } from "../ai";'],
  "ui/internal.ts": ['export const label = "button";'],
  "ui/nested/view.ts": ['export { label } from "../internal";'],
  "board/nested/view.ts": ['export { label } from "../../ui/internal";', "web-board-imports"],
  "board/view.test.ts": ['export type { Item } from "../identity";', "web-board-imports"],
  "board/view.stories.tsx": ['import "../game";', "web-board-imports"],
  "board/missing.ts": ['import "./absent";', "web-resolved-imports"],
  "board/cycle.ts": ['import "./other";', "no-circular-dependencies"],
  "board/other.ts": ['import "./cycle";', "no-circular-dependencies"],
  "extra/index.ts": ['import "../ui";', "web-known-module"],
  "unused/index.ts": ["export const value = 1;", "web-known-module-orphan"],
  "../test/external.ts": ['import "../src/ui/internal";', "web-external-public-entrypoints"],
  "../test/sample.ts": ['export const sample = "example";'],
  "ui/example.test.ts": ['import "./internal"; import "../../test/sample";'],
  "ui/example.stories.tsx": ['import "./internal"; import "../../test/sample";'],
  "ui/testing.ts": ['import "vitest";', "web-production-no-test-helpers"],
  "ui/storybook.ts": ['import "storybook/test";', "web-production-no-stories"],
  "ui/storybook-react.ts": ['import "@storybook/react";', "web-production-no-stories"],
  "i18n/transport.ts": ['import "@neurochess/client";', "web-no-client-transport"],
  "app/descriptor.ts": ['import "../sandbox/routes";', "web-app-imports"],
  "sandbox/routes.ts": ['export const load = () => import("./index");'],
  "sandbox/screen.ts": [
    'import "@neurochess/client/sandbox";',
    "client-sandbox-entrypoint-restricted",
  ],
  "board/chess.ts": ['import "@neurochess/chess";', "web-chess-only-analysis"],
  "analysis/replay.ts": [
    'import { replayPositions } from "@neurochess/chess"; void replayPositions;',
  ],
  "analysis/dynamic-chess.ts": ['void import("@neurochess/chess");', "web-chess-no-dynamic"],
  "analysis/direct.ts": [
    'import "../../../../../packages/chess/src/index.ts";',
    "web-chess-via-workspace",
  ],
};
const invalidComposition = {
  "main.tsx": ['import "./sandbox";', "web-entry-imports"],
  "configure-zod.ts": ['import "@neurochess/contracts";', "web-configure-zod-imports"],
  "sandbox/index.ts": ["export const load = 1;"],
  "sandbox/routes.ts": [
    'export * from "./index"; import "./screen";',
    "web-sandbox-lazy",
    "web-sandbox-descriptor-imports",
  ],
  "sandbox/screen.ts": ["export const screen = 1;"],
};

function write(path, source) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
}

function checkMatrix(src, modules) {
  let count = 0;
  for (const [owner, allowed] of Object.entries(publicImports)) {
    for (const kind of Object.keys(probes)) {
      const probe = modules.get(`${src}/${owner}/${kind}.ts`);
      for (const target of Object.keys(publicImports)) {
        const edge = probe.dependencies.find((dep) => dep.resolved === `${src}/${target}/index.ts`);
        const label = `${kind}: ${owner} → ${target}`;
        assert(edge, label);
        const expected = [];
        if (owner !== target && !allowed.includes(target)) expected.push(`web-${owner}-imports`);
        if (kind === "static" && lazy[owner]?.includes(target)) expected.push(`web-${owner}-lazy`);
        assert.deepEqual(edge.rules?.map((rule) => rule.name) ?? [], expected, label);
        count++;
      }
    }
  }
  return count;
}

export function checkWebModules(cruise) {
  // Stay inside the checkout for workspace resolution but outside test-fixtures/,
  // which production code is forbidden to import.
  const root = mkdtempSync(".architecture-");
  const src = `${root}/apps/web/src`;
  const trees = [
    [src, cases],
    [`${root}/invalid/apps/web/src`, invalidComposition],
  ];
  try {
    write(`${src}/styles.css`, "");
    const owners = Object.keys(publicImports);
    for (const owner of owners) {
      // Leaf targets keep forbidden reverse edges from introducing unrelated cycles.
      write(`${src}/${owner}/index.ts`, "export type Item = string;");
      for (const [kind, statement] of Object.entries(probes)) {
        write(`${src}/${owner}/${kind}.ts`, owners.map(statement).join("\n"));
      }
    }
    for (const [directory, fixtures] of trees) {
      for (const [file, [source]] of Object.entries(fixtures)) {
        write(`${directory}/${file}`, source);
      }
    }
    const report = cruise([root]);
    const modules = new Map(report.modules.map((module) => [module.source, module]));
    let count = checkMatrix(src, modules);
    for (const [directory, fixtures] of trees) {
      for (const [file, [, ...expected]] of Object.entries(fixtures)) {
        const module = modules.get(posix.join(directory, file));
        assert(module, file);
        const names = [module, ...module.dependencies].flatMap(
          (item) => item.rules?.map((rule) => rule.name) ?? [],
        );
        for (const rule of expected) {
          assert(names.includes(rule), `${file}: expected ${rule}, got [${names}]`);
        }
        if (!expected.length) assert.deepEqual(names, [], file);
        count++;
      }
    }
    return count;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
