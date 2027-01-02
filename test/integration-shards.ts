import { relative } from "node:path";

// Rounded seconds from a serial run, including imports. Only the expensive outliers
// need weights. New tests enter the same partition without updating a manifest.
const weights = new Map([
  ["email-auth", 11],
  ["room-realtime", 8],
  ["lifecycle", 8],
  ["provider-matrix", 8],
  ["saved-credential-operations", 7],
  ["ai-failure-policy", 6],
  ["room-recovery", 6],
  ["room-commands", 6],
  ["ai-turn-recovery", 5],
  ["ai-http", 5],
  ["request-limits", 5],
  ["analysis-races", 5],
  ["games", 4],
  ["room-session-fences", 4],
  ["room-admission-races", 4],
  ["history-deletion-races", 4],
]);

function cost(file: string): number {
  const api = /^apps\/api\/test\/(.+)\.integration\.test\.ts$/.exec(file);
  if (api) return weights.get(api[1]!) ?? 2;

  return file.startsWith("packages/database/") ? 1 : 3;
}

export function integrationShards<T extends { moduleId: string }>(
  files: readonly T[],
  root: string,
  count: number,
) {
  const groups = Array.from({ length: count }, () => ({ files: [] as T[], cost: 0 }));
  const entries = files.map((file) => {
    const path = relative(root, file.moduleId).replaceAll("\\", "/");

    return { file, path, cost: cost(path) };
  });
  // Discovery order and local Vitest caches may differ between CI runners.
  entries.sort((a, b) => b.cost - a.cost || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  for (const entry of entries) {
    const target = groups.reduce((a, b) => (a.cost <= b.cost ? a : b));
    target.files.push(entry.file);
    target.cost += entry.cost;
  }

  return groups.map((group) => group.files);
}

export async function integrationTargets(
  url: string,
  composeTemplate: string,
  lookup: (service: string, index: number) => Promise<string>,
): Promise<string[]> {
  const primary = new URL(url);
  // Never forward custom database credentials or connection settings to another port.
  const local = new URL(composeTemplate);
  local.port = primary.port;
  if (primary.hostname !== "127.0.0.1" || primary.href !== local.href) return [url];

  // A single explicitly configured PostgreSQL remains sufficient outside local Compose.
  const bindings = await Promise.all([
    lookup("postgres-test", 1),
    lookup("postgres-test-shard", 1),
    lookup("postgres-test-shard", 2),
  ]).catch(() => null);
  if (bindings?.[0] !== `127.0.0.1:${primary.port}`) return [url];
  if (new Set(bindings).size !== bindings.length) return [url];
  const targets: string[] = [];

  for (const binding of bindings) {
    const port = /^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(binding)?.[1];
    if (!port || Number(port) > 65535) return [url];
    local.port = port;
    targets.push(local.href);
  }

  return targets;
}
