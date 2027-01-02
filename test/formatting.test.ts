import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { ESLint } from "eslint";
import lintStaged from "lint-staged";
import { format, resolveConfig } from "prettier";
import tseslint from "typescript-eslint";
import { expect, it, vi } from "vitest";

const eslint = new ESLint({
  overrideConfig: tseslint.configs.disableTypeChecked,
  fix: true,
  fixTypes: ["layout"],
});

async function checkSpacing(expected: string, filePath = "test/example.ts") {
  const input = expected.replaceAll("\n\n", "\n");
  const results = await eslint.lintText(input, { filePath });
  expect(results).toMatchObject([{ messages: [], output: expected }]);
}

it.each(["js", "mjs", "cjs"])("inserts blank lines in .%s scripts", async (extension) => {
  await checkSpacing(
    "function next(value) {\n  const result = value + 1;\n\n  return result;\n}\nnext(1);",
    `scripts/example.${extension}`,
  );
});

it("separates imports, function declarations and exits while keeping short guards together", async () => {
  await checkSpacing(`import "./first";
import "./second";

function validate(value: number) {
  const minimum = 0;
  if (value > minimum) return;
  if (value === minimum) return;
  report(value);

  throw new RangeError();
}

export function next(value: number) {
  validate(value);

  return value + 1;
}`);
});

it.each([
  "if (ready) {\n  run();\n}",
  "if (ready) run();\nelse wait();",
  "for (let i = 0; i < 3; i++) {\n  run(i);\n}",
  "for (const key in items) {\n  run(key);\n}",
  "for (const item of items) {\n  run(item);\n}",
  "while (ready) {\n  run();\n}",
  "do {\n  run();\n} while (ready);",
  "do run();\nwhile (ready);",
  "try {\n  run();\n} catch (error) {\n  report(error);\n}",
  "try {\n  run();\n} finally {\n  cleanup();\n}",
])("separates control flow in both compact and expanded form (%#)", async (statement) => {
  const compact = statement.replaceAll(/\n */g, " ");
  await checkSpacing(`start();\n\n${compact}\n\nfinish();`);
  await checkSpacing(`start();\n\n${statement}\n\nfinish();`);
});

it("keeps ESLint and Prettier stable when a block expands and an unbraced guard wraps", async () => {
  const filePath = "scripts/example.mjs";
  const options = {
    ...(await resolveConfig(filePath, { editorconfig: true })),
    filepath: filePath,
  };
  const stagedEslint = new ESLint({ fix: true });
  const input = `export function validate(value) {
  const name = value.trim();
  if (!name) return;
  if (name.length > 40) throw new Error("Choose a shorter name before you continue to the next step.");
  console.log(name);
  if (name.startsWith("#")) { console.warn(name); }
  console.log("done");
}`;

  const [first] = await stagedEslint.lintText(input, { filePath });
  expect(first?.messages).toEqual([]);
  const formatted = await format(first?.output ?? input, options);
  expect(formatted).toBe(`export function validate(value) {
  const name = value.trim();
  if (!name) return;
  if (name.length > 40)
    throw new Error("Choose a shorter name before you continue to the next step.");
  console.log(name);

  if (name.startsWith("#")) {
    console.warn(name);
  }

  console.log("done");
}
`);

  const [second] = await stagedEslint.lintText(formatted, { filePath });
  expect(second?.messages).toEqual([]);
  expect(second?.output).toBeUndefined();
  expect(await format(formatted, options)).toBe(formatted);
});

it("formats staged .yaml and .yml files with Prettier", async ({ onTestFinished }) => {
  const cwd = mkdtempSync(join(tmpdir(), "neurochess-format-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) vi.stubEnv(key, undefined);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "--quiet");
  mkdirSync(join(cwd, ".github/workflows"), { recursive: true });
  const files = ["compose.yaml", ".github/workflows/ci.yml"];
  for (const file of files) writeFileSync(join(cwd, file), "name:    arena");
  git("add", "--", ...files);

  expect(await lintStaged({ cwd, configPath: resolve("package.json"), quiet: true })).toBe(true);
  for (const file of files) expect(git("show", `:${file}`)).toBe("name: arena\n");
});
