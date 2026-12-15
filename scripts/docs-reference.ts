import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  authOAuthProviderSchema,
  roomClientMessageSchema,
  roomServerMessageSchema,
} from "@neurochess/contracts";

import { AUTH_BASE_PATH } from "../apps/api/src/auth/constants.js";

const apiReference = "docs/reference/http-api.md";
const httpMethods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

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
    // The wildcard auth bridge admits only these explicit paths, email POSTs and provider callbacks.
    for (const [, method, path] of source.matchAll(
      /request\.method === "(GET|POST)" &&\s*path === "(\/[^"]+)"/g,
    )) {
      if (method && path) routes.add(`${method} ${AUTH_BASE_PATH}${path}`);
    }
    const emailTable = /const emailRequests = \{([^}]+)\}/.exec(source)?.[1] ?? "";
    for (const [, path] of emailTable.matchAll(/"(\/[^"]+)":/g)) {
      if (path) routes.add(`POST ${AUTH_BASE_PATH}${path}`);
    }
    if (source.includes('path.startsWith("/callback/")')) {
      for (const provider of authOAuthProviderSchema.options) {
        routes.add(`GET ${AUTH_BASE_PATH}/callback/${provider}`);
      }
    }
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
        continue;
      }
    } catch {
      // Parser errors can include fragments of private payloads.
    }
    errors.push(`${apiReference}:${start + 1}: invalid room ${kind} example`);
  }
  if (!hasSubscription && routes.has("GET /rooms/realtime")) {
    errors.push(`${apiReference}: missing room subscription example`);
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

export function analysisReferenceErrors(
  root: string,
  prose: string[],
  currentProfileId: string,
): string[] {
  const manifestPath = "apps/web/vendor/stockfish/manifest.json";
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
  if (profileId !== currentProfileId || version !== manifestVersion) {
    errors.push(`${manifestPath}: engine or current API profile mismatch`);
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
