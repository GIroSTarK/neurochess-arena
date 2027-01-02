import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import baseConfig from "@neurochess/config/tsconfig/base.json" with { type: "json" };
import browserConfig from "@neurochess/config/tsconfig/react.json" with { type: "json" };
import {
  authOAuthProviderSchema,
  roomClientMessageSchema,
  roomServerMessageSchema,
} from "@neurochess/contracts";
import ts from "typescript";
import { z } from "zod";

import type { AnalysisProfile } from "../apps/api/src/analysis/profiles.js";
import { authRoutes } from "../apps/api/src/auth/operations.js";

const apiReference = "docs/reference/http-api.md";
const httpMethods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

export function clientExampleErrors(root: string, code: string): string[] {
  const guide = "docs/reference/frontend-integration.md";
  if (!code.trim()) return [`${guide}: missing TypeScript examples`];
  const { options, errors } = ts.convertCompilerOptionsFromJson(
    {
      ...baseConfig.compilerOptions,
      ...browserConfig.compilerOptions,
      composite: false,
      types: [],
    },
    root,
  );
  if (errors.length) return [`${guide}: invalid compiler settings for client examples`];

  // Later blocks reuse the first block's imports. Blank lines preserve Markdown locations.
  const path = join(root, guide + ".ts").replaceAll("\\", "/");
  const example = ts.createSourceFile(path, code, ts.ScriptTarget.Latest);
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (file, ...args) => (file === path ? example : read(file, ...args));
  const program = ts.createProgram([path], options, host);
  const diagnostics = [
    ...program.getSyntacticDiagnostics(example),
    ...program.getSemanticDiagnostics(example),
  ];

  return diagnostics.map(({ start, code }) => {
    const { line } = example.getLineAndCharacterOfPosition(start ?? 0);

    return `${guide}:${line + 1}: invalid TypeScript example (TS${code})`;
  });
}

function collectRoutes(source: string, routes: Set<string>) {
  function add(method: string | undefined, path: string | undefined) {
    const verb = method?.toUpperCase();
    if (verb && path && httpMethods.has(verb)) routes.add(`${verb} ${path}`);
  }

  for (const [, method, path] of source.matchAll(
    /^\s*(?:app|routes)(?:\.withTypeProvider<\w+>\(\))?\.([a-z]+)\(\s*"([^"]+)"/gm,
  )) {
    add(method, path);
  }

  // Profile and credential handlers register a table of [path, schema, ...] tuples.
  for (const [, table, method] of source.matchAll(
    /for \(const \[path,[^\]]+\] of (\[[\s\S]*?\]) as const\) \{\s*routes\.([a-z]+)\(\s*path,/g,
  )) {
    if (!table) continue;
    for (const [, path] of table.matchAll(/\["(\/[^"]+)",/g)) add(method, path);
  }
}

export function routeInventory(root: string) {
  const directory = join(root, "apps/api/src");
  const routes = new Set<string>();
  const operational = new Set<string>();

  // Inspect the route declarations without starting the API, loading .env or opening a database.
  for (const name of ["app.ts", "monitoring/http.ts"]) {
    const file = join(directory, name);
    if (existsSync(file)) collectRoutes(readFileSync(file, "utf8"), operational);
  }

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name, "routes.ts");
    if (!entry.isDirectory() || !existsSync(file)) continue;
    const source = readFileSync(file, "utf8");
    collectRoutes(source, routes);
    if (entry.name !== "auth") continue;
    const allowlist = authRoutes({
      emailEnabled: true,
      oauthProviders: authOAuthProviderSchema.options,
    });
    for (const route of allowlist.keys()) routes.add(route);
  }

  return { routes, operational };
}

export function apiReferenceErrors(root: string, prose: string[], markdown: string): string[] {
  const errors: string[] = [];
  const { routes, operational } = routeInventory(root);
  const documented = new Set<string>();

  for (const [index, line] of prose.entries()) {
    for (const [, method, path] of line.matchAll(/`([A-Z]+) (\/[^`\s]+)`/g)) {
      if (!method || !path || !httpMethods.has(method)) continue;
      const route = `${method} ${path}`;
      documented.add(route);

      if (!routes.has(route) && !operational.has(route)) {
        errors.push(`${apiReference}:${index + 1}: unknown route ${route}`);
      }
    }
  }

  for (const route of routes) {
    if (!documented.has(route)) errors.push(`${apiReference}: missing route ${route}`);
  }

  const lines = markdown.split(/\r?\n/);
  const section = prose.indexOf("### Private room WebSocket protocol");
  let hasSubscription = false;
  let hasServerMessage = false;

  for (let i = section + 1; section >= 0 && i < lines.length && !prose[i]?.startsWith("#"); i++) {
    if (lines[i]?.trim() !== "```json") continue;
    const start = i;
    i++;
    while (i < lines.length && lines[i]?.trim() !== "```") i++;
    let kind = "message";

    try {
      const body: unknown = JSON.parse(lines.slice(start + 1, i).join("\n"));

      if (stringField(body, "type") === "subscribe") {
        kind = "subscription";

        if (i < lines.length && roomClientMessageSchema.safeParse(body).success) {
          hasSubscription = true;
          continue;
        }
      } else if (i < lines.length && roomServerMessageSchema.safeParse(body).success) {
        hasServerMessage = true;
        continue;
      }
    } catch {
      // Parser errors can include fragments of private payloads.
    }

    errors.push(`${apiReference}:${start + 1}: invalid room ${kind} example`);
  }

  if (routes.has("GET /rooms/realtime")) {
    if (!hasSubscription) errors.push(`${apiReference}: missing room subscription example`);
    if (!hasServerMessage) errors.push(`${apiReference}: missing room server message example`);
  }

  return errors;
}

function readJson(root: string, name: string): unknown {
  try {
    return JSON.parse(readFileSync(join(root, name), "utf8"));
  } catch {
    // Report the file and missing fields without exposing parser input.
    return undefined;
  }
}

function stringField(value: unknown, ...keys: string[]): string | undefined {
  for (const key of keys) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return;
    value = (value as Record<string, unknown>)[key];
  }

  return typeof value === "string" && value.trim() ? value : undefined;
}

export function playwrightReferenceErrors(root: string, markdown: string): string[] {
  const errors: string[] = [];
  const pins =
    /\bmcr\.microsoft\.com\/playwright:([\w.-]+)|\bplaywright(?:@([^\s`]+))?[ \t]+run-server\b/g;
  let version: string | undefined;

  for (const [index, line] of markdown.split(/\r?\n/).entries()) {
    for (const [, image, server] of line.matchAll(pins)) {
      version ??= stringField(
        readJson(root, "package-lock.json"),
        "packages",
        "node_modules/@playwright/test",
        "version",
      );
      if (!version) return ["package-lock.json: missing or invalid @playwright/test version"];
      const matches = image
        ? image === `v${version}` || image.startsWith(`v${version}-`)
        : server === version;
      if (matches) continue;
      errors.push(
        `docs/reference/testing.md:${index + 1}: Playwright ${image ? "image" : "server"} must match @playwright/test ${version}`,
      );
    }
  }

  return errors;
}

const artifactManifest = z.object({
  package: z.object({ version: z.string(), integrity: z.string(), tarball: z.string() }),
  files: z.record(
    z.string().regex(/^[\w-][\w .-]*$/),
    z.object({
      origin: z.enum(["npm", "vendored"]),
      bytes: z.int().positive(),
      sha256: z.hash("sha256"),
    }),
  ),
});

const manifestPath = "vendor/stockfish/manifest.json";

function artifactErrors(root: string, manifest: unknown, digest: string) {
  if (createHash("sha256").update(JSON.stringify(manifest)).digest("hex") !== digest) {
    return [`${manifestPath}: digest differs from the API profile`];
  }

  const parsed = artifactManifest.safeParse(manifest);

  if (!parsed.success || !Object.keys(parsed.data.files).length) {
    return [`${manifestPath}: invalid package or file inventory`];
  }

  const { package: pkg, files } = parsed.data;
  const errors: string[] = [];
  const lock = readJson(root, "package-lock.json");
  const locked = (key: string) => stringField(lock, "packages", "node_modules/stockfish", key);

  if (
    locked("version") !== pkg.version ||
    locked("integrity") !== pkg.integrity ||
    locked("resolved") !== pkg.tarball
  ) {
    errors.push(`${manifestPath}: package differs from package-lock.json`);
  }

  for (const [name, { origin, bytes, sha256 }] of Object.entries(files)) {
    const directory = origin === "npm" ? "node_modules/stockfish/bin" : "vendor/stockfish";

    try {
      const contents = readFileSync(join(root, directory, name));

      if (
        contents.length === bytes &&
        createHash("sha256").update(contents).digest("hex") === sha256
      ) {
        continue;
      }
    } catch {
      // Report missing and unreadable files without exposing local filesystem details.
    }

    errors.push(`${manifestPath}: missing or mismatched artifact ${name}`);
  }

  return errors;
}

export function analysisReferenceErrors(
  root: string,
  prose: string[],
  currentProfile: Pick<AnalysisProfile, "id" | "manifestSha256">,
): string[] {
  const manifest = readJson(root, manifestPath);
  const profileId = stringField(manifest, "profileId");
  const manifestVersion = stringField(manifest, "package", "version");
  const version = stringField(readJson(root, "apps/web/package.json"), "dependencies", "stockfish");
  const errors: string[] = [];

  if (!profileId || !manifestVersion || !version) {
    if (!profileId || !manifestVersion) {
      errors.push(`${manifestPath}: missing or invalid profileId or package.version`);
    }

    if (!version) errors.push("apps/web/package.json: missing or invalid dependencies.stockfish");

    return errors;
  }

  if (profileId !== currentProfile.id || version !== manifestVersion) {
    errors.push(`${manifestPath}: engine or current API profile mismatch`);
  } else {
    errors.push(...artifactErrors(root, manifest, currentProfile.manifestSha256));
  }

  const text = prose.join("\n");
  const profile = /^Current profile: `([^`]+)`/m.exec(text)?.[1];
  const engine = /`stockfish@([^`]+)`/.exec(text)?.[1];

  if (profile !== profileId || engine !== version) {
    errors.push(
      `docs/architecture/analysis.md: expected stockfish@${version} and current profile ${profileId}`,
    );
  }

  return errors;
}
