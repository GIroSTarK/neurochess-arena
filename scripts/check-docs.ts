import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

import {
  aiControllerRequestSchema,
  aiGameConfigurationSchema,
  aiTurnRequestSchema,
  guestSessionRequestSchema,
  lifecycleCommandSchema,
  modelDiscoveryRequestSchema,
} from "@neurochess/contracts";

import { type AnalysisProfile, currentAnalysisProfile } from "../apps/api/src/analysis/profiles.js";
import { EnvironmentValidationError, parseApiEnvironment } from "../apps/api/src/env.js";

import {
  analysisReferenceErrors,
  apiReferenceErrors,
  clientExampleErrors,
  playwrightReferenceErrors,
} from "./docs-reference.js";
import { checkDecisions, npmScriptChecker, unreachableGuides } from "./docs-structure.js";
import { budgetReferenceErrors, pricingReferenceErrors } from "./docs-tables.js";

const ignoredDirectories = new Set([
  ".git",
  ".idea",
  ".postgres-data",
  ".tmp",
  ".vite",
  ".vscode",
  "build",
  "coverage",
  "dist",
  "generated",
  "node_modules",
  "playwright-report",
  "test-results",
  "vendor",
]);

function documentationFiles(root: string) {
  const files: string[] = [];
  const tests = new Set<string>();
  function visit(directory: string): void {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);

      if (entry.isDirectory() && !ignoredDirectories.has(entry.name)) visit(path);
      else if (entry.isFile() && entry.name.endsWith(".md")) files.push(path);
      else if (entry.isFile() && /\.(?:test|spec)\.tsx?$/.test(entry.name)) {
        tests.add(relative(root, path).replaceAll("\\", "/"));
      }
    }
  }
  visit(root);
  const rebuild = join(root, "vendor/stockfish/REBUILD.md");
  if (existsSync(rebuild)) files.push(rebuild);

  return { files: files.sort(), tests };
}

function markdownLines(markdown: string, mode: "prose" | "typescript" = "prose"): string[] {
  let fence: string | undefined;
  let typeScript = false;

  return markdown.split(/\r?\n/).map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);

    if (fence !== undefined) {
      if (
        marker?.[1] !== undefined &&
        marker[1].startsWith(fence.slice(0, 1)) &&
        marker[1].length >= fence.length &&
        marker[2]?.trim() === ""
      ) {
        fence = undefined;

        return "";
      }

      return mode === "typescript" && typeScript ? line : "";
    }

    if (marker?.[1] !== undefined) {
      fence = marker[1];
      typeScript = /^(?:ts|typescript)$/.test(marker[2]?.trim() ?? "");

      return "";
    }

    return mode === "prose" ? line : "";
  });
}

function headingAnchors(lines: string[]): Set<string> {
  const anchors = new Set<string>();

  for (const line of lines) {
    const heading = /^ {0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/.exec(line)?.[1];
    if (heading === undefined) continue;
    const slug = heading
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]*>/g, "")
      .split(/(`+[^`]*`+)/g)
      .map((part) =>
        part.startsWith("`")
          ? part
          : part.replace(/(^|[\s(])(_{1,2})(.+?)\2(?=$|[\s).,:;!?])/g, "$1$3"),
      )
      .join("")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
      .replace(/ /g, "-");
    let anchor = slug;
    let suffix = 0;
    while (anchors.has(anchor)) anchor = `${slug}-${++suffix}`;
    anchors.add(anchor);
  }

  return anchors;
}

const inlineLink = /(?:\[ADR-(\d{4}))?\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\s*\)/g;
const referenceLink = /^ {0,3}\[[^\]]+\]:\s*(?:<([^>]+)>|(\S+))/;

function linkTargets(line: string) {
  const inline = [...line.matchAll(inlineLink)].map(([, adr, url, path]) => ({
    adr,
    destination: url ?? path ?? "",
  }));
  const reference = referenceLink.exec(line);
  if (reference) inline.push({ adr: undefined, destination: reference[1] ?? reference[2] ?? "" });

  return inline;
}

function environmentExampleErrors(root: string): string[] {
  try {
    const example = parseEnv(readFileSync(join(root, ".env.example"), "utf8"));

    if (example.BETTER_AUTH_SECRET !== "") {
      return [".env.example: expected an empty BETTER_AUTH_SECRET"];
    }

    parseApiEnvironment({ ...example, BETTER_AUTH_SECRET: "x".repeat(32) });

    return [];
  } catch (error) {
    if (error instanceof EnvironmentValidationError) {
      return [`.env.example: invalid API settings: ${error.variables.join(", ")}`];
    }

    return [".env.example: missing or unreadable environment example"];
  }
}

function environmentErrors(root: string, developmentLines: string[]): string[] {
  const source = readFileSync(join(root, "apps/api/src/env.ts"), "utf8");
  // Delimit the one schema rather than evaluating startup code or matching unrelated keys.
  // If its construction changes, fail closed so this extractor is reviewed with it.
  const schema =
    /const apiEnvironmentSchema = z\s*\.object\(\{([\s\S]*?)\n\s{2}\}\)\s*\.superRefine\(/.exec(
      source,
    )?.[1];
  const keys =
    schema === undefined
      ? []
      : [...schema.matchAll(/^ {4}([A-Z][A-Z0-9_]*):/gm)].flatMap((match) => match[1] ?? []);

  if (keys.length === 0) {
    return [
      "apps/api/src/env.ts: cannot locate the apiEnvironmentSchema object before superRefine",
    ];
  }

  const documented = new Set(
    developmentLines.flatMap((line) => {
      const firstCell = /^\s*\|([^|]+)\|/.exec(line)?.[1] ?? "";

      return [...firstCell.matchAll(/`([A-Z][A-Z0-9_]*)`/g)].map((match) => match[1]);
    }),
  );

  return keys
    .filter((key) => !documented.has(key))
    .map(
      (key) => `docs/development.md: API environment variable is missing from the table: ${key}`,
    );
}

export function checkDocumentation(
  root: string,
  analysisProfile: Pick<AnalysisProfile, "id" | "manifestSha256"> = currentAnalysisProfile,
): { filesChecked: number; errors: string[] } {
  root = realpathSync.native(root);
  const { files, tests } = documentationFiles(root);
  const checkScripts = npmScriptChecker(root);
  const sources = new Map(files.map((path) => [path, readFileSync(path, "utf8")]));
  const documents = new Map([...sources].map(([path, source]) => [path, markdownLines(source)]));
  const anchors = new Map([...documents].map(([path, lines]) => [path, headingAnchors(lines)]));
  const guides = new Map<string, Set<string>>();
  const { records, errors } = checkDecisions(root, documents);

  for (const [path, source] of sources) {
    const name = relative(root, path).replaceAll("\\", "/");
    const lines = documents.get(path) ?? [];
    const targets = new Set<string>();
    if (name.startsWith("docs/")) guides.set(name, targets);

    if (name === "docs/reference/http-api.md") {
      errors.push(...apiReferenceErrors(root, lines, source));
    }

    if (name === "docs/reference/frontend-integration.md") {
      errors.push(...clientExampleErrors(root, markdownLines(source, "typescript").join("\n")));
    }

    if (name === "docs/reference/testing.md") {
      errors.push(...playwrightReferenceErrors(root, source));
    }

    if (name === "docs/reference/providers.md") errors.push(...pricingReferenceErrors(lines));
    if (name === "docs/reference/runtime.md") errors.push(...budgetReferenceErrors(lines));

    if (name === "docs/architecture/analysis.md") {
      errors.push(...analysisReferenceErrors(root, lines, analysisProfile));
    }

    for (const [index, line] of lines.entries()) {
      const location = `${name}:${index + 1}`;

      if (!line.startsWith("# ADR-")) {
        for (const [label, id] of line.matchAll(/\bADR-(\d{4})\b/g)) {
          if (id && !records.has(id)) errors.push(`${location}: unknown ${label}`);
        }
      }

      for (const { adr, destination } of linkTargets(line)) {
        if (/^(?:file:|[a-z]:[\\/])/i.test(destination)) {
          errors.push(`${location}: use a repository-relative link`);
          continue;
        }

        if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(destination)) continue;
        let decoded: string;

        try {
          decoded = decodeURIComponent(destination);
        } catch {
          errors.push(`${location}: malformed local link: ${destination}`);
          continue;
        }

        const [pathname = "", fragment] = decoded.split("#", 2);
        const targetPath = pathname.split("?", 1)[0] ?? "";
        const target =
          targetPath === ""
            ? path
            : resolve(
                targetPath.startsWith("/") ? root : dirname(path),
                targetPath.replace(/^\//, ""),
              );
        const targetName = relative(root, target).replaceAll("\\", "/");

        if (isAbsolute(targetName) || targetName === ".." || targetName.startsWith("../")) {
          errors.push(`${location}: use a repository-relative link`);
          continue;
        }

        if (
          !documents.has(target) &&
          (!existsSync(target) || realpathSync.native(target) !== target)
        ) {
          errors.push(`${location}: local link target does not exist: ${destination}`);
          continue;
        }

        if (adr && !targetName.startsWith(`docs/decisions/${adr}-`)) {
          errors.push(`${location}: ADR-${adr} links to ${basename(target)}`);
        }

        if (documents.has(target)) targets.add(targetName);

        if (fragment && target.endsWith(".md")) {
          const targetAnchors =
            anchors.get(target) ?? headingAnchors(markdownLines(readFileSync(target, "utf8")));

          if (!targetAnchors.has(fragment)) {
            errors.push(`${location}: heading anchor does not exist: ${destination}`);
          }
        }
      }
    }

    // Commands in fenced examples are executable instructions even though their Markdown is literal.
    for (const [index, line] of source.split(/\r?\n/).entries()) {
      if (name.startsWith("docs/") && !name.startsWith("docs/decisions/")) {
        // Link targets already resolve against the document, including those starting with ./.
        const text = lines[index]
          ? line.replace(/\[[^\]]*\]\([^)]+\)/g, "").replace(referenceLink, "")
          : line;

        for (const [file] of text.matchAll(
          /(?<![\w*./-])(?:\.\.?\/)*(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:test|spec)\.tsx?\b/g,
        )) {
          const base = file.startsWith("../") ? posix.dirname(name) : ".";

          if (!tests.has(posix.join(base, file))) {
            errors.push(`${name}:${index + 1}: test file does not exist: ${file}`);
          }
        }
      }

      if (line.includes("npm")) errors.push(...checkScripts(line, `${name}:${index + 1}`));
    }
  }

  errors.push(...unreachableGuides(guides));
  errors.push(...environmentErrors(root, documents.get(join(root, "docs/development.md")) ?? []));
  errors.push(...environmentExampleErrors(root));

  return { filesChecked: files.length, errors };
}

const exampleSchemas = {
  bootstrapGuest: guestSessionRequestSchema,
  discoverModels: modelDiscoveryRequestSchema,
  createAiGame: aiGameConfigurationSchema,
  createAiHumanGame: aiGameConfigurationSchema,
  acquireController: aiControllerRequestSchema,
  heartbeat: aiControllerRequestSchema,
  activeTurn: aiTurnRequestSchema,
  pause: lifecycleCommandSchema,
  resume: lifecycleCommandSchema,
  pausedStep: aiTurnRequestSchema,
  recoverPause: lifecycleCommandSchema,
  acquireRecoveredController: aiControllerRequestSchema,
  resumeRecoveredGame: lifecycleCommandSchema,
  abort: lifecycleCommandSchema,
};

export function checkDocumentationExamples(examples: unknown): string[] {
  const file = "docs/examples/ai-lifecycle.json";

  if (typeof examples !== "object" || examples === null || Array.isArray(examples)) {
    return [`${file}: expected a named request payload object`];
  }

  const payloads = examples as Record<string, unknown>;
  const errors = Object.keys(payloads)
    .filter((name) => !Object.hasOwn(exampleSchemas, name))
    .map((name) => `${file}: no transport schema assigned to ${name}`);

  for (const [name, schema] of Object.entries(exampleSchemas)) {
    const parsed = schema.safeParse(payloads[name]);

    if (!parsed.success) {
      const paths = [
        ...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "root")),
      ];
      errors.push(`${file}: invalid ${name} payload at ${paths.join(", ")}`);
    }
  }

  if (errors.length === 0) {
    const data = payloads as {
      [K in keyof typeof exampleSchemas]: ReturnType<(typeof exampleSchemas)[K]["parse"]>;
    };
    const gameId = data.acquireController.gameId.toLowerCase();
    const controllerId = data.acquireController.controllerId.toLowerCase();
    const recovered = data.acquireRecoveredController.controllerId.toLowerCase();
    const commandIds = new Set<string>();
    const inconsistent = (name: string) =>
      errors.push(`${file}: inconsistent ${name} in walkthrough`);
    if (data.createAiGame.mode !== "ai_vs_ai") inconsistent("createAiGame");
    if (data.createAiHumanGame.seats.white.type !== "human") inconsistent("createAiHumanGame");

    // Resume, step and recovery all branch from the same paused revision.
    for (const [name, action, revision, controller] of [
      ["acquireController", "acquire", 0, controllerId],
      ["heartbeat", "heartbeat", 0, controllerId],
      ["activeTurn", undefined, 0, controllerId],
      ["pause", "pause", 1, controllerId],
      ["resume", "resume", 2, controllerId],
      ["pausedStep", undefined, 2, controllerId],
      ["recoverPause", "pause", 2, undefined],
      ["acquireRecoveredController", "acquire", 3, recovered],
      ["resumeRecoveredGame", "resume", 3, recovered],
      ["abort", "abort", 4, undefined],
    ] as const) {
      const command = data[name];
      const id = "commandId" in command ? command.commandId.toLowerCase() : undefined;

      if (
        command.gameId.toLowerCase() !== gameId ||
        ("action" in command ? command.action : undefined) !== action ||
        ("knownVersion" in command ? command.knownVersion : command.expectedVersion) !== revision ||
        ("controllerId" in command ? command.controllerId?.toLowerCase() : undefined) !==
          controller ||
        (name === "acquireRecoveredController" && recovered === controllerId) ||
        ("step" in command && command.step === true) !== (name === "pausedStep") ||
        (id && commandIds.has(id))
      ) {
        inconsistent(name);
      }

      if (id) commandIds.add(id);
    }
  }

  return errors;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(import.meta.dirname, "..");
  const result = checkDocumentation(root);
  result.errors.push(
    ...checkDocumentationExamples(
      JSON.parse(readFileSync(join(root, "docs/examples/ai-lifecycle.json"), "utf8")),
    ),
  );

  if (result.errors.length > 0) {
    process.stderr.write(`${result.errors.join("\n")}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(
      `Documentation checks passed for ${result.filesChecked} Markdown files and ${Object.keys(exampleSchemas).length} request examples.\n`,
    );
  }
}
