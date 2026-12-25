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
  manifestSha256: "a2c376109993b01769a88df882e7913fdbb93ffe9b5ab4cd1cc3784a1e81fc8e",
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
