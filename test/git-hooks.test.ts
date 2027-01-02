import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { expect, it, onTestFinished, vi } from "vitest";

function hookRepository() {
  const cwd = mkdtempSync(join(tmpdir(), "neurochess-hooks-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "HUSKY"])
    vi.stubEnv(key, undefined);
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(cwd, ".gitconfig"));
  vi.stubEnv("XDG_CONFIG_HOME", cwd);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
  git("init", "--quiet");
  copyFileSync("package.json", join(cwd, "package.json"));
  cpSync(".husky", join(cwd, ".husky"), {
    recursive: true,
    filter: (path) => basename(path) !== "_",
  });
  const prepare = () =>
    execFileSync(process.execPath, ["--run", "prepare"], { cwd, stdio: "pipe" });

  return { cwd, git, prepare };
}

it.each([
  { NODE_ENV: "production", HUSKY: undefined },
  { NODE_ENV: "development", HUSKY: "0" },
])("runs prepare without Husky for $NODE_ENV with HUSKY=$HUSKY", ({ NODE_ENV, HUSKY }) => {
  const { prepare } = hookRepository();
  vi.stubEnv("NODE_ENV", NODE_ENV);
  vi.stubEnv("HUSKY", HUSKY);
  // Keep the parent npm process's dev tools out of the installation.
  vi.stubEnv("PATH", dirname(process.execPath));
  expect(prepare).not.toThrow();
});

it(
  "fixes staged TypeScript using the committed types and restores unstaged edits",
  { timeout: 30_000 },
  () => {
    const { cwd, git, prepare } = hookRepository();
    symlinkSync(resolve("node_modules"), join(cwd, "node_modules"), "junction");
    copyFileSync("eslint.config.mjs", join(cwd, "eslint.config.mjs"));
    writeFileSync(
      join(cwd, "tsconfig.tests.json"),
      '{"compilerOptions":{"strict":true,"types":[]}}',
    );
    const types = join(cwd, "types.ts");
    writeFileSync(types, 'export function read(): string | number { return "ok"; }\n');
    git("add", "types.ts", "package.json");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Base");
    prepare();

    const edit = 'export function read(): string { return "ok"; }\n';
    writeFileSync(types, edit);
    const consumer =
      'import { read } from "./types.js";\n\nexport const value: string = read() as string;\n';
    writeFileSync(join(cwd, "consumer.ts"), consumer + "export const copy = value as string;\n");
    git("add", "consumer.ts");
    git("hook", "run", "pre-commit");

    expect(git("show", ":consumer.ts")).toBe(consumer + "export const copy = value;\n");
    expect(git("diff", "--cached", "--name-only")).toBe("consumer.ts\n");
    expect(readFileSync(types, "utf8")).toBe(edit);
  },
);
