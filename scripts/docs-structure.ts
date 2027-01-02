import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";

const statuses = new Set(["Proposed", "Accepted", "Superseded", "Rejected"]);
const recordName = /^(\d{4})-[^/\\]+\.md$/;

function packageManifest(root: string, directory = ".") {
  try {
    return JSON.parse(readFileSync(join(root, directory, "package.json"), "utf8")) as {
      name: string;
      scripts?: Record<string, string>;
      workspaces?: string[];
    };
  } catch {
    throw new Error(`${directory}/package.json: missing or invalid package manifest`);
  }
}

export function npmScriptChecker(root: string) {
  const { scripts, workspaces = [] } = packageManifest(root);

  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) {
    throw new Error("package.json must contain a scripts object");
  }

  const packages = workspaces.map((path) => ({ path, ...packageManifest(root, path) }));

  return (line: string, location: string) => {
    const errors: string[] = [];

    for (const [command] of line.matchAll(/\bnpm\s+(?=run\b|-)[^`;&|]+/g)) {
      const { values, positionals } = parseArgs({
        args: command.trim().split(/\s+/).slice(1),
        strict: false,
        options: {
          workspace: { type: "string", short: "w", multiple: true },
          workspaces: { type: "boolean" },
          prefix: { type: "string" },
        },
      });
      const [action, name] = positionals;
      if (action !== "run" && action !== "run-script") continue;
      const script = /^[\w:-]+/.exec(name ?? "")?.[0];
      if (!script) continue;
      const targets = new Set(values.workspaces ? workspaces : values.workspace);
      if (values.prefix) targets.add(values.prefix);

      if (targets.size === 0 && !Object.hasOwn(scripts, script)) {
        errors.push(`${location}: root npm script does not exist: ${script}`);
      }

      for (const value of targets) {
        const target = String(value)
          .replace(/^["']|["']$/g, "")
          .replace(/^\.\//, "")
          .replace(/\/$/, "");
        const workspace = packages.find(({ name, path }) => name === target || path === target);

        if (!workspace) errors.push(`${location}: unknown npm workspace`);
        else if (!Object.hasOwn(workspace.scripts ?? {}, script)) {
          errors.push(`${location}: npm script does not exist in ${workspace.path}: ${script}`);
        }
      }
    }

    return errors;
  };
}

export function unreachableGuides(links: ReadonlyMap<string, Set<string>>) {
  const index = "docs/README.md";
  if (!links.has(index)) return [`${index}: missing documentation index`];
  const reachable = new Set([index]);

  for (const page of reachable) {
    for (const target of links.get(page) ?? []) reachable.add(target);
  }

  return [...links.keys()]
    .filter((name) => !reachable.has(name))
    .map((name) => `${name}: unreachable from ${index}`);
}

export function checkDecisions(root: string, documents: ReadonlyMap<string, string[]>) {
  const errors: string[] = [];
  const directory = join(root, "docs/decisions");
  const index = join(directory, "README.md");
  const rows = new Map<string, string>();

  for (const [i, line] of (documents.get(index) ?? []).entries()) {
    const [, id, file, status] = /^\s*\|\s*\[(\d{4})\]\(([^)]+)\)\s*\|([^|]*)\|/.exec(line) ?? [];
    if (!id || !file) continue;

    if (recordName.exec(file)?.[1] !== id || !documents.has(join(directory, file))) {
      errors.push(`docs/decisions/README.md:${i + 1}: invalid index target for ADR-${id}`);
    } else if (rows.has(file)) {
      errors.push(`docs/decisions/${file}: duplicate ADR index entry`);
    } else {
      rows.set(file, status?.trim() ?? "");
    }
  }

  const records = new Map<string, string>();

  for (const [path, lines] of documents) {
    if (dirname(path) !== directory || path === index) continue;
    const file = basename(path);
    const name = `docs/decisions/${file}`;
    const id = recordName.exec(file)?.[1];

    if (!id) {
      errors.push(`${name}: expected NNNN-title.md`);
      continue;
    }

    const previous = records.get(id);

    if (previous) {
      errors.push(`${name}: ADR-${id} already used by ${previous}`);
    } else {
      records.set(id, file);
    }

    if (!lines[0]?.startsWith(`# ADR-${id}: `)) {
      errors.push(`${name}: expected heading for ADR-${id}`);
    }

    const metadata = (key: string) => {
      const prefix = `**${key}:**`;
      const fields = lines.filter((line) => line.startsWith(prefix));

      return fields.length === 1 ? fields[0]?.slice(prefix.length).trim() : undefined;
    };
    const date = metadata("Date");

    if (
      !date ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    ) {
      errors.push(`${name}: invalid ADR date`);
    }

    const status = metadata("Status");
    const indexed = rows.get(file);

    if (!status || !statuses.has(status)) errors.push(`${name}: invalid ADR status`);
    else if (!indexed) errors.push(`${name}: missing ADR index entry`);
    else if (indexed !== status) {
      errors.push(`${name}: index status ${indexed} differs from ${status}`);
    }
  }

  return { records, errors };
}
