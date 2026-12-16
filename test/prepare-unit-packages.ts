import { execFileSync } from "node:child_process";
import { join } from "node:path";

interface UnitProject {
  config: { root: string };
  onTestsRerun(build: () => void): void;
}

// Nested production builds and the maintenance CLI resolve package exports outside Vitest.
export default function preparePackages(project: UnitProject) {
  const root = project.config.root;
  const build = () => {
    execFileSync(
      process.execPath,
      [
        join(root, "node_modules/@neurochess/tsc/bin/tsc"),
        "-b",
        "--noCheck",
        join(root, "packages/contracts"),
        join(root, "packages/client"),
        join(root, "packages/chess"),
        join(root, "packages/database"),
      ],
      { cwd: root, stdio: "inherit", windowsHide: true },
    );
  };
  build();
  project.onTestsRerun(build);
}
