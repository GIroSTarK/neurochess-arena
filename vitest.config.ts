import { fileURLToPath } from "node:url";

import { baseTestConfig } from "@neurochess/config/vitest";
import { configDefaults, defineConfig } from "vitest/config";

function workspacePath(relativePath: string): string {
  return fileURLToPath(new URL(relativePath, import.meta.url));
}

const unitTestExclude = [...configDefaults.exclude, "**/*.integration.test.ts"];

export default defineConfig({
  resolve: {
    alias: {
      "@neurochess/chess": workspacePath("./packages/chess/src/index.ts"),
      "@neurochess/client/presentation": workspacePath("./packages/client/src/presentation.ts"),
      "@neurochess/client/sandbox": workspacePath("./packages/client/src/sandbox.ts"),
      "@neurochess/client": workspacePath("./packages/client/src/index.ts"),
      "@neurochess/contracts": workspacePath("./packages/contracts/src/index.ts"),
      "@neurochess/database": workspacePath("./packages/database/src/index.ts"),
    },
  },
  test: {
    ...baseTestConfig,
    exclude: unitTestExclude,
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          globalSetup: ["./test/prepare-unit-packages.ts"],
          include: [
            "apps/api/**/*.test.ts",
            "apps/web/**/*.test.ts",
            "packages/**/*.test.ts",
            "test/browser/**/*.test.ts",
            "test/e2e/**/*.test.ts",
            "test/operations/**/*.test.ts",
            "test/*.test.ts",
          ],
        },
      },
    ],
  },
});
