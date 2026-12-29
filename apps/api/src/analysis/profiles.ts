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
  manifestSha256: "24c5a8c7e773bb379c2cffda462252d350568ae34d34d1660ef4fff013c35571",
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
