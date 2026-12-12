import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startBrowserTestServer } from "./lifecycle.js";

export default async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "neurochess-analysis-build-"));
  const cleanup = () => rm(directory, { recursive: true, force: true });
  try {
    const stop = await startBrowserTestServer();
    process.env.E2E_ANALYSIS_DIRECTORY = directory;
    return async () => {
      try {
        await stop();
      } finally {
        delete process.env.E2E_ANALYSIS_DIRECTORY;
        await cleanup();
      }
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
