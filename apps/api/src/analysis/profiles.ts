export interface AnalysisProfile {
  readonly id: string;
  readonly rank: number;
  readonly manifestSha256: string;
  readonly maxDepth: number;
  readonly maxDurationMs: number;
}

// SHA-256 of UTF-8 JSON.stringify(manifest) binds engine/source/options regardless of whitespace.
export const currentAnalysisProfile: AnalysisProfile = Object.freeze({
  id: "sf19-lite-single-v1",
  rank: 1,
  manifestSha256: "2729496b929e3e5069d26b15018cf21ccdf1e4c7673a51dd70caae6d3d4dec87",
  maxDepth: 18,
  maxDurationMs: 3000,
});

export interface AnalysisProfiles {
  readonly current: AnalysisProfile;
  readonly known: readonly AnalysisProfile[];
}
export const analysisProfiles: AnalysisProfiles = Object.freeze({
  current: currentAnalysisProfile,
  known: Object.freeze([currentAnalysisProfile]),
});

export class AnalysisProfileObsoleteError extends Error {
  constructor(readonly currentProfileId: string) {
    super("profile_obsolete");
  }
}
