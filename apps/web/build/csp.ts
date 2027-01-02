import { statSync } from "node:fs";
import { posix, resolve } from "node:path";

import type { Plugin, PreviewOptions, ResolvedServerUrls } from "vite";

import manifest from "../../../vendor/stockfish/manifest.json" with { type: "json" };

type PreviewOrigin = Pick<PreviewOptions, "host" | "https">;

function apiSources(value: unknown, preview?: PreviewOrigin): string[] {
  // Invalid configuration must still allow the app to render its local startup error.
  if (typeof value !== "string" || !URL.canParse(value)) return [];
  const url = new URL(value);
  const local =
    preview?.host === "localhost" &&
    !preview.https &&
    url.protocol === "http:" &&
    url.hostname === "localhost";

  if (
    (!local && url.protocol !== "https:") ||
    !/^[a-z0-9.-]+$/.test(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    return [];
  }

  return [url.origin, `${local ? "ws" : "wss"}://${url.host}/rooms/realtime`];
}

export function htmlPolicy(apiOrigin: unknown, preview?: PreviewOrigin) {
  return [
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
    ["connect-src", "'self'", ...apiSources(apiOrigin, preview)].join(" "),
    "worker-src 'self'",
  ].join("; ");
}

function engineFile(extension: string) {
  const [name, extra] = Object.entries(manifest.files)
    .filter(([name, file]) => file.origin === "npm" && name.endsWith(extension))
    .map(([name]) => name);

  if (!name || extra !== undefined || !/^[\w.-]+$/.test(name)) {
    throw new Error("Expected a single engine asset for each extension");
  }

  return name;
}

export function stockfishPolicy(webBase: URL) {
  if (
    !/^[\w-][\w.-]*$/.test(manifest.profileId) ||
    !["http:", "https:"].includes(webBase.protocol) ||
    webBase.username ||
    webBase.password ||
    webBase.search ||
    webBase.hash ||
    !webBase.pathname.endsWith("/") ||
    /[,;\s*]/.test(webBase.href)
  ) {
    throw new Error("Invalid engine policy base");
  }

  const directory = new URL(`engines/${manifest.profileId}/`, webBase);
  const wasm = new URL(engineFile(".wasm"), directory);

  return {
    path: new URL(engineFile(".js"), directory).pathname,
    header: `default-src 'none'; script-src 'wasm-unsafe-eval'; worker-src 'none'; connect-src ${wasm.href}`,
  };
}

function previewWorker(base: string, { local, network }: ResolvedServerUrls) {
  const headers = new Map<string, string>();
  let path: string | undefined;
  // Vite can advertise either localhost or its address depending on Node's DNS order.
  const loopback = ["localhost", "127.0.0.1", "[::1]"];

  for (const address of [...local, ...network]) {
    const url = new URL(base, address);
    const hosts = loopback.includes(url.hostname) ? loopback : [url.hostname];

    for (const host of hosts) {
      url.hostname = host;
      const policy = stockfishPolicy(url);
      path = policy.path;
      headers.set(url.host, policy.header);
    }
  }

  if (!path) throw new Error("No resolved origin for the preview worker");

  return { path, headers };
}

// Vite decodes and normalizes paths before serving files, including on case-insensitive disks.
function assetPath(path: string) {
  try {
    return posix.resolve("/", decodeURI(path).replaceAll("\\", "/")).toLowerCase();
  } catch {
    return path;
  }
}

export function previewCsp(): Plugin {
  return {
    name: "arena-preview-csp",
    configurePreviewServer(server) {
      const { config } = server;
      // Vite skips its own missing-build check when a plugin installs this hook.
      const outDir = config.environments.client?.build.outDir ?? config.build.outDir;
      const directory = resolve(config.root, outDir);

      if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error(
          `The directory "${outDir}" does not exist. Run npm run build --workspace @neurochess/web before preview.`,
        );
      }

      const header = "Content-Security-Policy";
      const html = htmlPolicy(config.env.VITE_API_BASE_URL, config.preview);
      let worker: ReturnType<typeof previewWorker> | undefined;
      server.middlewares.use((request, response, next) => {
        if (server.resolvedUrls) worker ??= previewWorker(config.base, server.resolvedUrls);
        const path = request.url?.split(/[?#]/, 1)[0] ?? "/";
        // The request can only select a precomputed policy, never supply a source.
        const authority = request.headers[":authority"] ?? request.headers.host;
        const policy =
          path === worker?.path && typeof authority === "string"
            ? worker.headers.get(authority.toLowerCase())
            : undefined;
        response.setHeader(header, policy ?? html);

        if (!policy && worker && assetPath(path) === assetPath(worker.path)) {
          response.statusCode = 404;
          response.end();

          return;
        }

        next();
      });

      // A missing script can fall through Vite's static handler to the SPA document.
      return () => {
        server.middlewares.use((_request, response, next) => {
          response.setHeader(header, html);
          next();
        });
      };
    },
  };
}
