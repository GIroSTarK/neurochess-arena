import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { expect, it } from "vitest";

import { analysisProfiles, currentAnalysisProfile } from "./profiles.js";

it("binds the writable server profile to the distributed engine, options and source provenance", async () => {
  expect(currentAnalysisProfile).toMatchObject({
    id: "sf19-lite-single-v1",
    rank: 1,
    maxDepth: 18,
    maxDurationMs: 3000,
  });
  expect(analysisProfiles).toEqual({
    current: currentAnalysisProfile,
    known: [currentAnalysisProfile],
  });
  const manifest: unknown = JSON.parse(
    await readFile(new URL("../../../../vendor/stockfish/manifest.json", import.meta.url), "utf8"),
  );
  expect(createHash("sha256").update(JSON.stringify(manifest)).digest("hex")).toBe(
    currentAnalysisProfile.manifestSha256,
  );
  expect(manifest).toMatchObject({
    profileId: currentAnalysisProfile.id,
    rank: currentAnalysisProfile.rank,
    package: { version: "19.0.2" },
    score: {
      depth: [0, currentAnalysisProfile.maxDepth],
      durationMs: [0, currentAnalysisProfile.maxDurationMs],
    },
  });
});
