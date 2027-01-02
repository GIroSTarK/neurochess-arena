import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { get, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { preview } from "vite";
import { expect, test, vi } from "vitest";

import manifest from "../../../vendor/stockfish/manifest.json" with { type: "json" };

import { htmlPolicy, stockfishPolicy } from "./csp";

const root = join(import.meta.dirname, "..");
const engine = `engines/${manifest.profileId}/`;
const files = Object.entries(manifest.files)
  .filter(([, file]) => file.origin === "npm")
  .map(([name]) => name);
const script = engine + files.find((name) => name.endsWith(".js"))!;
const wasm = engine + files.find((name) => name.endsWith(".wasm"))!;

test("HTML grants embedded assets and same-origin workers without enabling inline JS", () => {
  const directives = htmlPolicy("https://api.example.com:8443/").split("; ");
  expect(directives).toEqual([
    "default-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
    "object-src 'none'",
    "script-src 'self'",
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: https://avatars.githubusercontent.com https://googleusercontent.com https://*.googleusercontent.com",
    "media-src 'self'",
    "connect-src 'self' https://api.example.com:8443 wss://api.example.com:8443/rooms/realtime",
    "worker-src 'self'",
  ]);
});

test("HTTP and WS require both a local HTTP preview and a localhost API", () => {
  const api = "http://localhost:3001";
  const local = { host: "localhost" };
  expect(htmlPolicy(api, local).split("; ")).toContain(
    "connect-src 'self' http://localhost:3001 ws://localhost:3001/rooms/realtime",
  );

  for (const preview of [
    undefined,
    { host: "localhost", https: {} },
    { host: "arena.example.com" },
    { host: "127.0.0.1" },
    { host: true },
  ]) {
    expect.soft(htmlPolicy(api, preview).split("; ")).toContain("connect-src 'self'");
  }

  expect(htmlPolicy("http://example.com", local).split("; ")).toContain("connect-src 'self'");
});

test("a missing or invalid API origin grants no additional connection sources", () => {
  for (const origin of [
    undefined,
    "http://example.com",
    "https://user@example.com",
    "https://*.example.com",
    "https://example.com/path",
    "https://example.com?query",
    "https://example.com#fragment",
    "https://example.com;script-src",
  ]) {
    expect(htmlPolicy(origin).split("; ")).toContain("connect-src 'self'");
  }
});

test("preview reports a missing client build before listening", async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), "arena-missing-build-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const outDir = join(dir, "missing");
  const start = preview({
    root,
    build: { outDir: dir },
    environments: { client: { build: { outDir } } },
    preview: { port: 0 },
  }).then((server) => server.close());
  await expect(start).rejects.toThrow(outDir);
});

test.for(["127.0.0.1", "localhost"])(
  "preview restricts each worker to its own WASM when Vite advertises %s",
  async (advertised, { onTestFinished }) => {
    const dir = await mkdtemp(join(tmpdir(), "arena-worker-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    await mkdir(join(dir, engine), { recursive: true });
    await writeFile(join(dir, script), script);
    const server = await preview({
      root,
      base: "/arena/",
      build: { outDir: dir },
      preview: { host: "127.0.0.1", port: 0 },
    });
    onTestFinished(() => server.close());
    const url = new URL(script, server.resolvedUrls!.local[0]);
    const { port } = url;
    // Exercise both DNS orders and a LAN address without listening outside loopback.
    server.resolvedUrls!.local = [`http://${advertised}:${port}/arena/`];
    server.resolvedUrls!.network = [`http://192.0.2.1:${port}/arena/`];
    function request(host: string) {
      return new Promise<IncomingMessage>((resolve, reject) => {
        get(url, { headers: { host: `${host}:${port}` } }, (response) => {
          response.resume();
          resolve(response);
        }).on("error", reject);
      });
    }

    for (const host of ["localhost", "127.0.0.1", "192.0.2.1"]) {
      const response = await request(host);
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-security-policy"]).toBe(
        `default-src 'none'; script-src 'wasm-unsafe-eval'; worker-src 'none'; connect-src http://${host}:${port}/arena/${wasm}`,
      );
    }

    const unknown = await request("192.0.2.2");
    expect(unknown.statusCode).toBe(404);
    expect(unknown.headers["content-security-policy"]).not.toContain("192.0.2.2");
  },
);

test.each([
  ["/", "/"],
  ["/arena/", "/arena/"],
  ["/arena", "/arena/"],
])("preview selects the worker policy only for its script under %s", async (base, expectedBase) => {
  vi.stubEnv("VITE_API_BASE_URL", "http://localhost:3001");
  const dir = await mkdtemp(join(tmpdir(), "arena-csp-"));

  try {
    await mkdir(join(dir, engine), { recursive: true });

    for (const path of ["index.html", "privacy.html", engine + "index.html", script]) {
      await writeFile(join(dir, path), path);
    }

    const server = await preview({
      root,
      base,
      build: { outDir: dir },
      logLevel: "error",
      preview: { host: "localhost", port: 0 },
    });

    try {
      const url = new URL(expectedBase, server.resolvedUrls!.local[0]);
      const policy = htmlPolicy("http://localhost:3001", { host: "localhost" });

      for (const path of ["", "history", "privacy.html", engine + "index.html"]) {
        const response = await fetch(new URL(path, url));
        expect(response.status).toBe(200);
        expect(response.headers.get("content-security-policy")).toBe(policy);
        await response.text();
      }

      const response = await fetch(new URL(script + "?v=1", url));
      expect(await response.text()).toBe(script);
      const expected = `default-src 'none'; script-src 'wasm-unsafe-eval'; worker-src 'none'; connect-src ${new URL(wasm, url).href}`;
      expect(response.headers.get("content-security-policy")).toBe(expected);
      expect(stockfishPolicy(url)).toEqual({ path: expectedBase + script, header: expected });

      for (const alias of [
        script.replace(".js", "%2Ejs"),
        script.replace("engines/", "engines//"),
        script + "/",
      ]) {
        const rejected = await fetch(new URL(alias, url), { redirect: "manual" });
        expect.soft(rejected.status, alias).toBe(404);
        expect.soft(await rejected.text(), alias).not.toBe(script);
      }

      await rm(join(dir, script));
      const fallback = await fetch(new URL(script, url), { headers: { Accept: "text/html" } });
      expect(await fallback.text()).toBe("index.html");
      expect(fallback.headers.get("content-security-policy")).toBe(policy);
    } finally {
      await server.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
