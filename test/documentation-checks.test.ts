import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import examples from "../docs/examples/ai-lifecycle.json";
import { checkDocumentation, checkDocumentationExamples } from "../scripts/check-docs.js";

const temporaryRoots: string[] = [];
const environmentExample = [
  "BETTER_AUTH_URL=http://localhost:3001",
  "BETTER_AUTH_SECRET=",
  "DATABASE_URL=postgresql://localhost/fixture",
].join("\n");

function decision(id: string, status = "Accepted", date = "2026-09-14") {
  return `# ADR-${id}: Example\n\n**Status:** ${status}  \n**Date:** ${date}\n`;
}

function repository(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "neurochess-docs-"));
  temporaryRoots.push(root);
  const guides = new Set(["docs/development.md", ...Object.keys(files)]);

  for (const [path, contents] of Object.entries({
    ".env.example": environmentExample,
    "package.json": JSON.stringify({ scripts: { lint: "eslint .", "test:unit": "vitest run" } }),
    "docs/README.md": [...guides]
      .filter((file) => file.startsWith("docs/") && file.endsWith(".md"))
      .map((file) => `[Guide](<../${file}>)`)
      .join("\n"),
    "apps/api/src/env.ts": [
      "const unrelated = { NOT_AN_ENVIRONMENT_VARIABLE: true };",
      "const apiEnvironmentSchema = z",
      "  .object({",
      "    API_HOST: z.string(),",
      "    API_PORT: z.number(),",
      "  })",
      "  .superRefine(() => {});",
      "throw new Error('The environment source must never be executed');",
    ].join("\n"),
    "docs/development.md":
      "# Development\n\n| Variable | Purpose |\n| --- | --- |\n| `API_HOST`, `API_PORT` | API |\n",
    ...files,
  })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }

  return root;
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("documentation drift checks", () => {
  describe("reference tables", () => {
    const providers = "docs/reference/providers.md";
    const runtime = "docs/reference/runtime.md";
    const prices = readFileSync(new URL("../docs/reference/providers.md", import.meta.url), "utf8")
      .split(/\r?\n\r?\n/)
      .filter((block) => block.includes("Version `") || block.includes("USD per million tokens"))
      .join("\n\n")
      .replace(/\[pricing catalogue\]\([^)]+\)/, "catalogue");
    const budgets = readFileSync(new URL("../docs/reference/runtime.md", import.meta.url), "utf8")
      .split(/\r?\n\r?\n/)
      .find((block) => block.includes("Per IP/minute"))!;

    it("checks all published rows independent of their ordering", () => {
      const rows = budgets.split("\n");
      const root = repository({
        [providers]: prices,
        [runtime]: [...rows.slice(0, 2), ...rows.slice(2).reverse()].join("\n"),
      });
      expect(checkDocumentation(root).errors).toEqual([]);
    });

    it.each([
      ["rate", /\d+\.\d+(?= \/)/, "999999"],
      ["rounded rate", /\d+\.\d+(?= \/)/, "$&000000000000000000001"],
      ["dimension", /ordinary input/, "other dimension"],
      ["source", /https:\/\/[^)]+/, "https://private-canary.invalid"],
      ["model", /\| (\w+) `[^`]+`/, "| $1 `other-model`"],
      ["version", /Version `[^`]+`/, "Version `unknown`"],
    ] as const)("detects a wrong catalogue %s without echoing the row", (_, before, after) => {
      const errors = checkDocumentation(
        repository({ [providers]: prices.replace(before, after) }),
      ).errors;
      expect(errors).toContainEqual(expect.stringContaining("pricing"));
      expect(errors.join()).not.toContain("private-canary");
    });

    it.each([
      ["IP", "reads", 3],
      ["identity", "analysisWrite", 4],
      ["in-flight", "auth", 5],
      ["anonymous", "bootstrap", 4],
      ["handshake", "handshake", 5],
    ] as const)("detects drift in the %s budget", (_, policy, column) => {
      const rows = budgets.split("\n").map((row) => {
        if (!row.includes(`\`${policy}\``)) return row;
        const cells = row.split("|");
        cells[column] = "999999";

        return cells.join("|");
      });
      const root = repository({ [runtime]: rows.join("\n") });
      expect(checkDocumentation(root).errors).toContainEqual(
        expect.stringContaining("request budget"),
      );
    });

    it("fails on missing, duplicate and absent table rows", () => {
      for (const [file, table] of [
        [providers, prices],
        [runtime, budgets],
      ] as const) {
        const lines = table.trimEnd().split("\n");
        const last = lines.pop()!;

        for (const broken of ["", lines.join("\n"), [table, last].join("\n")]) {
          expect(checkDocumentation(repository({ [file]: broken })).errors.length).toBeGreaterThan(
            0,
          );
        }
      }
    });
  });

  it("matches documented methods and paths to direct and table-driven registrations", () => {
    const root = repository({
      "apps/api/src/games/routes.ts": [
        'routes.get("/games/:gameId", requestHandler);',
        'routes.post("/games", create);',
        'for (const [path, body] of [["/profile", schema]] as const) {',
        "  routes.post(path, {schema: {body}}, update);",
        "}",
        'throw new Error("The API must never start");',
      ].join("\n"),
      "docs/reference/http-api.md": [
        "`GET /games/:gameId` and `POST /profile`",
        "`GET /games`",
      ].join("\n"),
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/reference/http-api.md:2: unknown route GET /games",
      "docs/reference/http-api.md: missing route POST /games",
    ]);
  });

  it("checks PUT, PATCH and DELETE in both directions for direct and table-driven routes", () => {
    const root = repository({
      "apps/api/src/games/routes.ts": [
        'routes.put("/games/:id", update);',
        'app.delete("/games/:id", remove);',
        'for (const [path, body] of [["/profile", schema], ["/settings", schema]] as const) {',
        "  routes.patch(path, {schema: {body}}, update);",
        "}",
      ].join("\n"),
      "docs/reference/http-api.md": [
        "`PUT /games/:id` and `PATCH /profile`",
        "`DELETE /games`",
      ].join("\n"),
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/reference/http-api.md:2: unknown route DELETE /games",
      "docs/reference/http-api.md: missing route DELETE /games/:id",
      "docs/reference/http-api.md: missing route PATCH /settings",
    ]);
  });

  it("recognizes optional references to declared probes and monitoring routes", () => {
    const root = repository({
      "apps/api/src/app.ts": 'routes.get("/health", live);\nroutes.get("/ready", ready);',
      "apps/api/src/monitoring/http.ts":
        'app.withTypeProvider<ZodTypeProvider>().get("/internal/operations", read);',
      "docs/reference/http-api.md": "`GET /health` and `GET /internal/operations`\n`POST /ready`",
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/reference/http-api.md:2: unknown route POST /ready",
    ]);
  });

  it("distinguishes the auth allowlist from the wildcard bridge", () => {
    const root = repository({
      "apps/api/src/auth/routes.ts": 'app.route({ url: "/api/auth/*", handler });',
      "docs/reference/http-api.md": [
        "`POST /api/auth/reset-password` and `GET /api/auth/get-session`",
        "`GET /api/auth/callback/google` and `GET /api/auth/callback/github`",
        "`POST /api/auth/delete-user`",
        "`POST /api/auth/sign-out` and `POST /api/auth/delete-account`",
        "`POST /api/auth/sign-in/email` and `POST /api/auth/sign-up/email`",
        "`POST /api/auth/send-verification-email` and `GET /api/auth/verify-email`",
        "`POST /api/auth/request-password-reset` and `GET /api/auth/sign-in/social`",
      ].join("\n"),
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/reference/http-api.md:3: unknown route POST /api/auth/delete-user",
      "docs/reference/http-api.md:7: unknown route GET /api/auth/sign-in/social",
      "docs/reference/http-api.md: missing route POST /api/auth/sign-in/social",
    ]);
  });

  it("reports missing and mismatched decision entries, preserving dated scope notes", () => {
    const root = repository({
      "docs/decisions/README.md": "| [0001](0001-engine.md) | Superseded | Engine |",
      "docs/decisions/0001-engine.md": decision("0001") + "\n**Scope update:** Partially replaced.",
      "docs/decisions/0002-web.md": decision("0002"),
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/decisions/0001-engine.md: index status Superseded differs from Accepted",
      "docs/decisions/0002-web.md: missing ADR index entry",
    ]);
  });

  it("rejects reused ADR numbers even when both files have index entries", () => {
    const root = repository({
      "docs/decisions/README.md": [
        "| [0001](0001-engine.md) | Accepted | Engine |",
        "| [0001](0001-web.md) | Accepted | Web |",
      ].join("\n"),
      "docs/decisions/0001-engine.md": decision("0001"),
      "docs/decisions/0001-web.md": decision("0001"),
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/decisions/0001-web.md: ADR-0001 already used by 0001-engine.md",
    ]);
  });

  it("rejects an extra index row pointing to an existing decision with another number", () => {
    const root = repository({
      "docs/decisions/README.md": [
        "| [0001](0001-engine.md) | Accepted | Engine |",
        "| [0002](0001-engine.md) | Accepted | Web |",
      ].join("\n"),
      "docs/decisions/0001-engine.md": decision("0001"),
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/decisions/README.md:2: invalid index target for ADR-0002",
    ]);
  });

  it.each([
    ["expected heading for ADR-0001", decision("0002"), "Accepted"],
    ["invalid ADR status", decision("0001", "Current"), "Current"],
    ["invalid ADR date", decision("0001", "Proposed", "2026-02-29"), "Proposed"],
    ["invalid ADR status", decision("0001") + "**Status:** Rejected", "Accepted"],
    ["invalid ADR date", decision("0001") + "**Date:** 2026-09-15", "Accepted"],
  ])("reports %s (case %#)", (message, record, status) => {
    const root = repository({
      "docs/decisions/README.md": `| [0001](0001-engine.md) | ${status} | Engine |`,
      "docs/decisions/0001-engine.md": record,
    });
    expect(checkDocumentation(root).errors).toEqual([`docs/decisions/0001-engine.md: ${message}`]);
  });

  it("does not silently skip a misnumbered decision file", () => {
    const root = repository({ "docs/decisions/001-engine.md": decision("0001") });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/decisions/001-engine.md: expected NNNN-title.md",
    ]);
  });

  it("reports duplicate rows for a single ADR", () => {
    const row = "| [0001](0001-engine.md) | Accepted | Engine |";
    const root = repository({
      "docs/decisions/README.md": `${row}\n${row}`,
      "docs/decisions/0001-engine.md": decision("0001"),
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/decisions/0001-engine.md: duplicate ADR index entry",
    ]);
  });

  it("requires exact test paths even when the basename exists in another workspace", () => {
    const root = repository({
      "apps/api/test/games.integration.test.ts": "",
      "docs/reference/testing.md": [
        "See `games.integration.test.ts` and `apps/api/test/games.integration.test.ts`.",
        "```text",
        "npm run test:unit -- packages/chess/games.integration.test.ts",
        "```",
        "Use `*.test.ts` with `.test.tsx`.",
        "[games.integration.test.ts](../../apps/api/test/games.integration.test.ts)",
      ].join("\n"),
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/reference/testing.md:1: test file does not exist: games.integration.test.ts",
      "docs/reference/testing.md:3: test file does not exist: packages/chess/games.integration.test.ts",
    ]);
  });

  it("checks ./ from the repository and ../ from the guide without falling back to basenames", () => {
    const root = repository({
      "test/e2e/room.spec.ts": "",
      "docs/reference/local.test.ts": "",
      "docs/reference/testing.md": [
        "Run `./test/e2e/room.spec.ts` or see `../../test/e2e/room.spec.ts`.",
        "Run `./test/e2e/deleted.spec.ts` and `./room.spec.ts`.",
        "```text",
        "npm run test:unit -- ../test/e2e/room.spec.ts",
        "```",
        "[Local test](./local.test.ts)",
        "[Broken link](../../test/e2e/deleted.spec.ts)",
      ].join("\n"),
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/reference/testing.md:7: local link target does not exist: ../../test/e2e/deleted.spec.ts",
      "docs/reference/testing.md:2: test file does not exist: ./test/e2e/deleted.spec.ts",
      "docs/reference/testing.md:2: test file does not exist: ./room.spec.ts",
      "docs/reference/testing.md:4: test file does not exist: ../test/e2e/room.spec.ts",
    ]);
  });

  it("checks Playwright image and server pins independently against the locked client version", () => {
    const root = repository({
      "package.json": JSON.stringify({
        scripts: {},
        devDependencies: { "@playwright/test": "^1.2.0" },
      }),
      "package-lock.json": JSON.stringify({
        packages: { "node_modules/@playwright/test": { version: "1.2.3" } },
      }),
      "docs/reference/testing.md": [
        "docker pull mcr.microsoft.com/playwright:v1.2.3-noble",
        "npx -y playwright@1.2.3 run-server",
        "docker run mcr.microsoft.com/playwright:v1.2.1-noble npx -y playwright@1.2.3 run-server",
        "npx -y playwright@1.2.2 run-server",
        "docker run mcr.microsoft.com/playwright:v1.2.3-noble npx -y playwright@1.2.0 run-server",
        "npx playwright run-server",
      ].join("\n"),
      "docs/reference/browser.md": "Reference host, Playwright 1.0.0",
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/reference/testing.md:3: Playwright image must match @playwright/test 1.2.3",
      "docs/reference/testing.md:4: Playwright server must match @playwright/test 1.2.3",
      "docs/reference/testing.md:5: Playwright server must match @playwright/test 1.2.3",
      "docs/reference/testing.md:6: Playwright server must match @playwright/test 1.2.3",
    ]);
  });

  it("reports an unavailable Playwright pin instead of trusting an unverifiable command", () => {
    const root = repository({
      "docs/reference/testing.md": "npx -y playwright@1.2.3 run-server",
    });
    expect(checkDocumentation(root).errors).toEqual([
      "package-lock.json: missing or invalid @playwright/test version",
    ]);
  });

  it("type-checks client examples together against package types without executing or printing them", () => {
    const file = "docs/reference/frontend-integration.md";
    const guide = [
      "```ts",
      'import type { Client } from "@neurochess/client";',
      "declare const client: Client;",
      "```",
      "A separate block uses the same client.",
      "```typescript",
      'client.send("private-canary");',
      "```",
      "```text",
      "invalid TypeScript",
      "```",
    ].join("\n");
    const types = "node_modules/@neurochess/client/index.d.ts";
    const root = repository({
      [file]: guide,
      [types]: "export interface Client { send(value: string): void }",
    });
    expect(checkDocumentation(root).errors).toEqual([]);
    writeFileSync(join(root, types), 'export interface Client { send(value: "other"): void }');
    expect(checkDocumentation(root).errors).toEqual([
      "docs/reference/frontend-integration.md:7: invalid TypeScript example (TS2345)",
    ]);
  });

  it("reports missing client examples", () => {
    const file = "docs/reference/frontend-integration.md";
    expect(checkDocumentation(repository({ [file]: "No example" })).errors).toEqual([
      `${file}: missing TypeScript examples`,
    ]);
  });

  describe("analysis references", () => {
    const manifest = "vendor/stockfish/manifest.json";
    const web = "apps/web/package.json";
    const guide = "docs/architecture/analysis.md";
    const engine = "node_modules/stockfish/bin/engine.wasm";
    const source = "vendor/stockfish/source.tar.gz";
    const pkg = {
      version: "19.0.2",
      integrity: "sha512-fixture",
      tarball: "https://example.org/engine.tgz",
    };
    const data = {
      profileId: "fixture-profile",
      package: pkg,
      files: {
        "engine.wasm": {
          origin: "npm",
          bytes: 3,
          sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        },
        "source.tar.gz": {
          origin: "vendored",
          bytes: 5,
          sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
        },
      },
    };
    const profile = {
      id: data.profileId,
      manifestSha256: createHash("sha256").update(JSON.stringify(data)).digest("hex"),
    };
    const files = {
      [web]: JSON.stringify({ dependencies: { stockfish: "19.0.2" } }),
      [manifest]: JSON.stringify(data, null, 2),
      [engine]: "abc",
      [source]: "hello",
      "package-lock.json": JSON.stringify({
        packages: {
          "node_modules/stockfish": {
            version: pkg.version,
            integrity: pkg.integrity,
            resolved: pkg.tarball,
          },
        },
      }),
      [guide]: "Use `stockfish@19.0.2`.\nCurrent profile: `fixture-profile`.",
    };

    it("compares the manifest with the supplied API profile independently of the checkout", () => {
      const root = repository(files);
      expect(checkDocumentation(root, profile).errors).toEqual([]);
      expect(checkDocumentation(root, { ...profile, id: "other-profile" }).errors).toEqual([
        "vendor/stockfish/manifest.json: engine or current API profile mismatch",
      ]);
    });

    it.each([
      [engine, "abd", "engine.wasm"],
      [source, "private-canary", "source.tar.gz"],
      [source, undefined, "source.tar.gz"],
    ] as const)(
      "rejects missing or changed Stockfish bytes for %s (case %#)",
      (path, value, name) => {
        const root = repository(files);

        if (value === undefined) rmSync(join(root, path));
        else writeFileSync(join(root, path), value);

        expect(checkDocumentation(root, profile).errors).toEqual([
          `${manifest}: missing or mismatched artifact ${name}`,
        ]);
      },
    );

    it("rejects a truncated manifest even when every remaining file is intact", () => {
      const root = repository({
        ...files,
        [manifest]: JSON.stringify({
          ...data,
          files: { "engine.wasm": data.files["engine.wasm"] },
        }),
      });
      expect(checkDocumentation(root, profile).errors).toEqual([
        `${manifest}: digest differs from the API profile`,
      ]);
    });

    it("checks package integrity against the lockfile", () => {
      const root = repository({
        ...files,
        "package-lock.json": files["package-lock.json"].replace("sha512-fixture", "private-canary"),
      });
      expect(checkDocumentation(root, profile).errors).toEqual([
        `${manifest}: package differs from package-lock.json`,
      ]);
    });

    it("reports only the stale guide when the package and manifest agree", () => {
      const root = repository({
        ...files,
        [guide]: "Use `stockfish@19.0.1`.\nCurrent profile: `previous-profile`.",
      });
      expect(checkDocumentation(root, profile).errors).toEqual([
        "docs/architecture/analysis.md: expected stockfish@19.0.2 and current profile fixture-profile",
      ]);
    });

    it("rejects a manifest for a different engine version", () => {
      const root = repository({
        ...files,
        [manifest]: JSON.stringify({
          profileId: "fixture-profile",
          package: { version: "19.0.1" },
        }),
      });
      expect(checkDocumentation(root, profile).errors).toEqual([
        "vendor/stockfish/manifest.json: engine or current API profile mismatch",
      ]);
    });

    it.each([
      ["missing", {}],
      ["malformed", { [manifest]: "{private-canary", [web]: "[" }],
      [
        "incomplete",
        { [manifest]: '{"profileId":"fixture-profile"}', [web]: '{"dependencies":{}}' },
      ],
    ] as const)("reports %s inputs without exposing their contents", (_, inputs) => {
      const root = repository({ [guide]: files[guide], ...inputs });
      expect(checkDocumentation(root, profile).errors).toEqual([
        "vendor/stockfish/manifest.json: missing or invalid profileId or package.version",
        "apps/web/package.json: missing or invalid dependencies.stockfish",
      ]);
    });
  });

  it("validates documented socket subscriptions without printing the payload", () => {
    const root = repository({
      "docs/reference/http-api.md": [
        "### Private room WebSocket protocol",
        "```json",
        JSON.stringify({ protocol: 2, type: "subscribe", gameId: "private-canary" }),
        "```",
      ].join("\n"),
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/reference/http-api.md:2: invalid room subscription example",
    ]);
  });

  it("accepts both directions of room messages and rejects invalid server frames safely", () => {
    const gameId = "22222222-2222-4222-8222-222222222222";
    const presence = {
      protocol: 1,
      type: "presence",
      gameId,
      sequence: 1,
      online: { white: true, black: false },
    };
    const root = repository({
      "apps/api/src/realtime/routes.ts": 'app.get("/rooms/realtime", upgrade);',
      "docs/reference/http-api.md": [
        "### Private room WebSocket protocol",
        "`GET /rooms/realtime`",
        "```json",
        JSON.stringify({ protocol: 1, type: "subscribe", gameId, expectedIdentity: "guest" }),
        "```",
        "```json",
        JSON.stringify(presence),
        "```",
        "```json",
        JSON.stringify({ ...presence, sequence: "private-canary" }),
        "```",
      ].join("\n"),
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/reference/http-api.md:9: invalid room message example",
    ]);
  });

  it("still requires a valid subscription when the section only shows server messages", () => {
    const root = repository({
      "apps/api/src/realtime/routes.ts": 'app.get("/rooms/realtime", upgrade);',
      "docs/reference/http-api.md": [
        "### Private room WebSocket protocol",
        "`GET /rooms/realtime`",
        "```json",
        '{"protocol":1,"type":"access_lost"}',
        "```",
      ].join("\n"),
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/reference/http-api.md: missing room subscription example",
    ]);
  });

  it("requires a server example alongside the room subscription", () => {
    const root = repository({
      "apps/api/src/realtime/routes.ts": 'app.get("/rooms/realtime", upgrade);',
      "docs/reference/http-api.md": [
        "### Private room WebSocket protocol",
        "`GET /rooms/realtime`",
        "```json",
        '{"protocol":1,"type":"subscribe","gameId":"22222222-2222-4222-8222-222222222222","expectedIdentity":"guest"}',
        "```",
      ].join("\n"),
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/reference/http-api.md: missing room server message example",
    ]);
  });

  it("does not silently skip a missing documentation index", () => {
    const root = repository({});
    rmSync(join(root, "docs/README.md"));
    expect(checkDocumentation(root).errors).toEqual([
      "docs/README.md: missing documentation index",
    ]);
  });

  it("finds guides unreachable from the index, including isolated cycles", () => {
    const root = repository({
      "docs/README.md": "[Setup](development.md#development)\n```md\n[Example](a.md)\n```",
      "docs/development.md":
        "| `API_HOST`, `API_PORT` | API |\n# Development\n[More][ref]\n[ref]: reference/more.md",
      "docs/reference/more.md": "[Index](../README.md)",
      "docs/a.md": "[Second](b.md)",
      "docs/b.md": "[First](a.md)",
    });
    expect(checkDocumentation(root).errors).toEqual([
      "docs/a.md: unreachable from docs/README.md",
      "docs/b.md: unreachable from docs/README.md",
    ]);
  });

  it("catches obsolete ADR numbers in prose without reading fenced examples as references", () => {
    const root = repository({
      "docs/decisions/README.md": "| [0001](0001-engine.md) | Accepted | Engine |",
      "docs/decisions/0001-engine.md": decision("0001"),
      "README.md": "See ADR-0001 and ADR-0012.\n```md\nSee ADR-0013.\n```",
    });
    expect(checkDocumentation(root).errors).toEqual(["README.md:1: unknown ADR-0012"]);
  });

  it("checks an ADR link label against the target even when both decisions exist", () => {
    const root = repository({
      "docs/decisions/README.md": [
        "| [0001](0001-engine.md) | Accepted | Engine |",
        "| [0002](0002-web.md) | Proposed | Web |",
      ].join("\n"),
      "docs/decisions/0001-engine.md": decision("0001") + "[ADR-0002](0002-web.md#decision)",
      "docs/decisions/0002-web.md": decision("0002", "Proposed") + "## Decision",
      "README.md": "[ADR-0001](docs/decisions/0002-web.md#decision)",
    });
    expect(checkDocumentation(root).errors).toEqual(["README.md:1: ADR-0001 links to 0002-web.md"]);
  });

  it("rejects machine-specific paths and links outside the checkout", () => {
    const root = repository({
      "README.md":
        "[Local](D:/work/docs/setup.md)\n[File](file:///work/setup.md)\n[Parent](%2E%2E/)",
    });
    expect(checkDocumentation(root).errors).toEqual([
      "README.md:1: use a repository-relative link",
      "README.md:2: use a repository-relative link",
      "README.md:3: use a repository-relative link",
    ]);
  });

  it("matches local paths case-sensitively on every host", () => {
    const root = repository({ "README.md": "[Setup](Docs/Development.md)" });
    expect(checkDocumentation(root).errors).toEqual([
      "README.md:1: local link target does not exist: Docs/Development.md",
    ]);
  });

  it("reports missing local files with the referring file and line", () => {
    const root = repository({ "README.md": "# Project\n\n[Missing](docs/missing.md)\n" });

    expect(checkDocumentation(root).errors).toEqual([
      "README.md:3: local link target does not exist: docs/missing.md",
    ]);
  });

  it("rejects a stale anchor after a heading is renamed", () => {
    const root = repository({
      "README.md": "[Setup](docs/setup.md#local-setup)",
      "docs/setup.md": "# Setup\n\n## Updated setup\n",
    });

    expect(checkDocumentation(root).errors).toEqual([
      "README.md:1: heading anchor does not exist: docs/setup.md#local-setup",
    ]);
  });

  it("resolves inline heading formatting, encoded paths, and duplicate heading suffixes", () => {
    const root = repository({
      "README.md":
        "[First](docs/setup%20guide.md#api_env--setup)\n[Repeat](docs/setup%20guide.md#api_env--setup-1)",
      "docs/setup guide.md": "# `API_ENV` — **Setup**\n\n# `API_ENV` — **Setup**\n",
    });

    expect(checkDocumentation(root).errors).toEqual([]);
  });

  it("rejects a duplicate-heading anchor when the duplicate was removed", () => {
    const root = repository({
      "README.md": "[Repeat](docs/setup.md#setup-1)",
      "docs/setup.md": "# Setup\n",
    });

    expect(checkDocumentation(root).errors).toEqual([
      "README.md:1: heading anchor does not exist: docs/setup.md#setup-1",
    ]);
  });

  it("removes underscore emphasis while preserving underscores inside code headings", () => {
    const root = repository({
      "README.md": "[Heading](docs/setup.md#bold-italic-_api_env_)",
      "docs/setup.md": "# __Bold__ _italic_ `_API_ENV_`\n",
    });

    expect(checkDocumentation(root).errors).toEqual([]);
  });

  it("ignores fenced links and shell comments when finding Markdown headings", () => {
    const root = repository({
      "README.md": "[Shell](docs/setup.md#shell-example)",
      "docs/setup.md": [
        "# Setup",
        "~~~bash",
        "# Shell example",
        "[Not a link](missing.md)",
        "npm run lint",
        "~~~",
        "````markdown",
        "```",
        "# Shell example",
        "````",
      ].join("\n"),
    });

    expect(checkDocumentation(root).errors).toEqual([
      "README.md:1: heading anchor does not exist: docs/setup.md#shell-example",
    ]);
  });

  it("checks reference links and local fragments without contacting external links", () => {
    const root = repository({
      "README.md":
        "# Project\n[Local](#project)\n[External](https://example.invalid/no-file#heading)\n[Guide][setup]\n\n[setup]: docs/setup.md#missing\n",
      "docs/setup.md": "# Setup\n",
    });

    expect(checkDocumentation(root).errors).toEqual([
      "README.md:6: heading anchor does not exist: docs/setup.md#missing",
    ]);
  });

  it("checks root npm commands in prose and fences before forwarded arguments", () => {
    const root = repository({
      "README.md":
        "Run `npm run missing`.\n```sh\nnpm run misspelled\nnpm run test:unit\nnpm run lint -- --workspace unknown\n```\n",
    });

    expect(checkDocumentation(root).errors).toEqual([
      "README.md:1: root npm script does not exist: missing",
      "README.md:3: root npm script does not exist: misspelled",
    ]);
  });

  it("resolves workspace scripts by package name or path without falling back to root scripts", () => {
    const root = repository({
      "package.json": JSON.stringify({
        scripts: { lint: "eslint" },
        workspaces: ["apps/api", "apps/web"],
      }),
      "apps/api/package.json": JSON.stringify({
        name: "@neurochess/api",
        scripts: { start: "node server.js", build: "tsc" },
      }),
      "apps/web/package.json": JSON.stringify({
        name: "@neurochess/web",
        scripts: { build: "vite build" },
      }),
      "README.md": [
        "Run `npm run start --workspace @neurochess/api`.",
        "npm run-script start -w ./apps/api",
        "npm run build --workspaces",
        "npm run lint --workspace=apps/api",
        "npm -w @neurochess/web run start",
        "npm run start --workspace @neurochess/missing",
        "npm run start --workspaces",
        'npm run lint --workspace="apps/web"',
        "npm run lint --workspace",
        "Use npm to run npm run unknown",
      ].join("\n"),
    });
    expect(checkDocumentation(root).errors).toEqual([
      "README.md:4: npm script does not exist in apps/api: lint",
      "README.md:5: npm script does not exist in apps/web: start",
      "README.md:6: unknown npm workspace",
      "README.md:7: npm script does not exist in apps/web: start",
      "README.md:8: npm script does not exist in apps/web: lint",
      "README.md:9: unknown npm workspace",
      "README.md:10: root npm script does not exist: unknown",
    ]);
  });

  it("validates only the example environment with a temporary secret", () => {
    const root = repository({ ".env": "API_PORT=private-canary" });
    expect(checkDocumentation(root).errors).toEqual([]);
    writeFileSync(join(root, ".env.example"), environmentExample + "\nAPI_PORT=private-canary");
    expect(checkDocumentation(root).errors).toEqual([
      ".env.example: invalid API settings: API_PORT",
    ]);
    writeFileSync(join(root, ".env.example"), "BETTER_AUTH_SECRET=");
    expect(checkDocumentation(root).errors).toEqual([
      ".env.example: invalid API settings: BETTER_AUTH_URL, DATABASE_URL",
    ]);
    writeFileSync(
      join(root, ".env.example"),
      environmentExample.replace("SECRET=", "SECRET=private-canary"),
    );
    expect(checkDocumentation(root).errors).toEqual([
      ".env.example: expected an empty BETTER_AUTH_SECRET",
    ]);
    rmSync(join(root, ".env.example"));
    expect(checkDocumentation(root).errors).toEqual([
      ".env.example: missing or unreadable environment example",
    ]);
  });

  it("finds first-party Markdown recursively and includes Stockfish rebuild instructions", () => {
    const root = repository({
      "packages/example/README.md": "[Missing](missing.md)",
      "vendor/stockfish/REBUILD.md": "[Missing](missing.md)",
      "vendor/stockfish/source/README.md": "[Upstream](missing.md)",
      "node_modules/upstream/README.md": "[Upstream](missing.md)",
      "apps/web/dist/README.md": "[Generated](missing.md)",
      ".git/README.md": "[Internal](missing.md)",
    });

    expect(checkDocumentation(root).errors).toEqual([
      "packages/example/README.md:1: local link target does not exist: missing.md",
      "vendor/stockfish/REBUILD.md:1: local link target does not exist: missing.md",
    ]);
  });

  it("requires each actual API environment key in a table, not only prose", () => {
    const root = repository({
      "docs/development.md":
        "# Development\n\n| Variable | Purpose |\n| --- | --- |\n| `API_HOST` | API |\n\nThe API uses `API_PORT`.\n",
    });

    expect(checkDocumentation(root).errors).toEqual([
      "docs/development.md: API environment variable is missing from the table: API_PORT",
    ]);
  });

  it("fails explicitly when the environment schema can no longer be extracted", () => {
    const root = repository({ "apps/api/src/env.ts": "const schema = { API_HOST: true };" });

    expect(checkDocumentation(root).errors).toEqual([
      "apps/api/src/env.ts: cannot locate the apiEnvironmentSchema object before superRefine",
    ]);
  });
});

describe("documented request examples", () => {
  it.each([
    ["activeTurn", { gameId: examples.pause.commandId }],
    ["resume", { expectedVersion: 3 }],
    ["pausedStep", { step: false }],
    ["recoverPause", { controllerId: examples.pause.controllerId }],
    ["acquireRecoveredController", { controllerId: examples.pause.controllerId }],
    ["resumeRecoveredGame", { controllerId: examples.pause.controllerId }],
    ["heartbeat", { knownVersion: 1 }],
    ["abort", { commandId: examples.pause.commandId }],
    ["abort", { action: "pause" }],
  ] as const)("rejects schema-valid inconsistent walkthrough data for %s", (name, values) => {
    const result = checkDocumentationExamples({
      ...examples,
      [name]: { ...examples[name], ...values },
    });
    expect(result).toContain(
      "docs/examples/ai-lifecycle.json: inconsistent " + name + " in walkthrough",
    );
  });

  it("accepts the checked-in lifecycle walkthrough payloads", () => {
    expect(checkDocumentationExamples(examples)).toEqual([]);
  });

  it("compares game and controller UUIDs case-insensitively across recovery", () => {
    const data = structuredClone(examples);
    const game = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const original = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const recovered = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

    for (const request of Object.values(data)) {
      if ("gameId" in request) request.gameId = game;

      if ("controllerId" in request) {
        request.controllerId =
          request.controllerId === examples.acquireController.controllerId ? original : recovered;
      }
    }

    data.acquireController.gameId = game.toUpperCase();
    data.heartbeat.controllerId = original.toUpperCase();
    data.acquireRecoveredController.controllerId = recovered.toUpperCase();
    expect(checkDocumentationExamples(data)).toEqual([]);

    data.acquireRecoveredController.controllerId = original.toUpperCase();
    data.resumeRecoveredGame.controllerId = original;
    expect(checkDocumentationExamples(data)).toEqual([
      "docs/examples/ai-lifecycle.json: inconsistent acquireRecoveredController in walkthrough",
    ]);
  });

  it("rejects a lifecycle payload that no longer follows the public transport schema", () => {
    expect(
      checkDocumentationExamples({
        ...examples,
        activeTurn: { ...examples.activeTurn, expectedVersion: -1 },
      }),
    ).toEqual(["docs/examples/ai-lifecycle.json: invalid activeTurn payload at expectedVersion"]);
  });

  it("rejects unmapped examples instead of silently leaving them unchecked", () => {
    expect(checkDocumentationExamples({ ...examples, unknownRequest: {} })).toEqual([
      "docs/examples/ai-lifecycle.json: no transport schema assigned to unknownRequest",
    ]);
  });
});
