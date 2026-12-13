import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { expect, it } from "vitest";

import { analysisProfiles, currentAnalysisProfile } from "./profiles.js";

it.each([
  {
    id: "sf19-lite-single-v1",
    rank: 1,
    manifestSha256: "c9754d2b8f63e155af343a1db8fbe569a3a912a1a5d0d8343d10b175a85f7a76",
  },
  {
    id: "sf19-lite-single-v2",
    rank: 2,
    manifestSha256: "fe9208942f8c8bccec13358f6db033cae7c1bc6de7a6c7870a084c02a4920756",
  },
])("preserves the profile and manifest for saved $id samples", async (profile) => {
  expect(analysisProfiles.known).toContainEqual({
    ...profile,
    maxDepth: 18,
    maxDurationMs: 3000,
  });
  const previous: unknown = JSON.parse(
    await readFile(
      new URL(`../../../web/vendor/stockfish/profiles/${profile.id}.json`, import.meta.url),
      "utf8",
    ),
  );
  expect(createHash("sha256").update(JSON.stringify(previous)).digest("hex")).toBe(
    profile.manifestSha256,
  );
});

it("binds the writable server profile to the distributed engine, options and source provenance", async () => {
  expect(currentAnalysisProfile).toMatchObject({ id: "sf19-lite-single-v3", rank: 3 });
  expect(analysisProfiles.known).toContainEqual(currentAnalysisProfile);
  const manifest: unknown = JSON.parse(
    await readFile(new URL("../../../web/vendor/stockfish/manifest.json", import.meta.url), "utf8"),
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
