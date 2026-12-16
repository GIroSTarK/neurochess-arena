import { fileURLToPath } from "node:url";

import { baseTestConfig } from "@neurochess/config/vitest";
import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

function workspacePath(relativePath: string): string {
  return fileURLToPath(new URL(relativePath, import.meta.url));
}

// Keep this allowlist shared by Node inclusion and DOM exclusion. Audit each new
// file (including controller splits) before opting it out of the DOM environment.
const webNodeTestFiles = [
  "apps/web/src/analysis/protocol.test.ts",
  "apps/web/src/analysis/uci.test.ts",
  "apps/web/src/analysis/worker-client.test.ts",
  "apps/web/src/analysis/scheduler.test.ts",
  "apps/web/src/gameplay/analysis-controller.test.ts",
  "apps/web/src/gameplay/archive.test.ts",
  "apps/web/src/routing/route-data.test.ts",
  "apps/web/src/routing/fenced-results.test.ts",
  "apps/web/src/routing/route-urls.test.ts",
  "apps/web/src/position/position.test.ts",
  "apps/web/src/position/squares.test.ts",
  "apps/web/src/position/replay.test.ts",
  "apps/web/src/match/telemetry.test.ts",
  "apps/web/src/match/presentation.test.ts",
  "apps/web/src/match/store.test.ts",
  "apps/web/src/match/controller-lease.test.ts",
  "apps/web/src/match/ai-turn-runner.test.ts",
  "apps/web/src/match/commands.test.ts",
  "apps/web/src/match/cost-format.test.ts",
  "apps/web/src/match/invocation-feed.test.ts",
  "apps/web/src/match/seat-credentials.test.ts",
  "apps/web/src/match/session.test.ts",
  "apps/web/src/gameplay/snapshot.test.ts",
  "apps/web/src/rooms/controller.test.ts",
  "apps/web/src/rooms/store.test.ts",
  "apps/web/src/sandbox/route-data.test.ts",
  "apps/web/src/sandbox/store.test.ts",
  "apps/web/src/sandbox/presentation.test.ts",
  "apps/web/src/sandbox/controller.commands.test.ts",
  "apps/web/src/sandbox/controller.recovery.test.ts",
  "apps/web/src/sandbox/controller.archive.test.ts",
  "apps/web/src/api/sandbox-client.test.ts",
  "apps/web/src/api/http.test.ts",
  "apps/web/src/api/transport-contract.test.ts",
  "apps/web/src/api/client-responses.test.ts",
  "apps/web/src/api/ai-client.test.ts",
  "apps/web/src/api/analysis-client.test.ts",
  "apps/web/src/api/auth-client.test.ts",
  "apps/web/src/api/credential-client.test.ts",
  "apps/web/src/api/public-game-client.test.ts",
  "apps/web/src/api/room-client.test.ts",
  "apps/web/src/api/room-game-client.test.ts",
  "apps/web/src/api/room-realtime-client.test.ts",
  "apps/web/src/app/env.test.ts",
  "apps/web/src/test/http.test.ts",
  "apps/web/src/test/match-api.test.ts",
];
const unitTestExclude = [...configDefaults.exclude, "**/*.integration.test.ts"];

export default defineConfig({
  define: {
    "import.meta.env.SANDBOX_ENABLED": '"true"',
  },
  plugins: [react()],
  resolve: {
    alias: {
      "@neurochess/chess": workspacePath("./packages/chess/src/index.ts"),
      "@neurochess/client/compat": workspacePath("./packages/client/src/compat.ts"),
      "@neurochess/client/presentation": workspacePath("./packages/client/src/presentation.ts"),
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
          name: "web",
          environment: "jsdom",
          include: ["apps/web/src/**/*.test.{ts,tsx}"],
          exclude: webNodeTestFiles,
          setupFiles: [workspacePath("./apps/web/src/test/setup.ts")],
        },
      },
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          globalSetup: ["./test/prepare-unit-packages.ts"],
          include: [
            "apps/api/**/*.test.ts",
            "apps/web/*.test.ts",
            "packages/**/*.test.ts",
            "test/e2e/**/*.test.ts",
            "test/*.test.ts",
            ...webNodeTestFiles,
          ],
        },
      },
    ],
  },
});
