import { baseTestConfig } from "@neurochess/config/vitest";
import { configDefaults, defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

import { integrationShards } from "./test/integration-shards.js";
import base from "./vitest.config.js";

class IntegrationSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]) {
    const { root, shard } = this.ctx.config;
    if (!shard) return files;
    const selected = integrationShards(files, root, shard.count)[shard.index - 1];
    if (!selected) throw new Error("Invalid integration shard");

    return selected;
  }
}

export default defineConfig({
  resolve: base.resolve ?? {},
  test: {
    ...baseTestConfig,
    environment: "node",
    include: [
      "apps/**/*.integration.test.ts",
      "packages/**/*.integration.test.ts",
      "test/browser/**/*.integration.test.ts",
    ],
    exclude: [...configDefaults.exclude],
    globalSetup: ["./test/integration-setup.ts"],
    fileParallelism: false,
    sequence: { sequencer: IntegrationSequencer },
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
