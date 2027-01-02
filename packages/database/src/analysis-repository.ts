import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";

import type { DatabaseConnection, SelectExecutor } from "./client.js";
import { gameAnalysisSamples } from "./schema/analysis.js";

export type StoredAnalysisRecord = typeof gameAnalysisSamples.$inferSelect;
export type NewAnalysisRecord = Omit<StoredAnalysisRecord, "recordedAt">;
export interface AnalysisReader {
  getAnalysisSamples(
    userId: string,
    gameId: string,
    limit: number,
    afterPly?: number,
  ): Promise<StoredAnalysisRecord[]>;
}
export interface AnalysisTransaction {
  lockAnalysisSamples(
    userId: string,
    gameId: string,
    plies: number[],
  ): Promise<StoredAnalysisRecord[]>;
  saveAnalysisSamples(samples: NewAnalysisRecord[]): Promise<StoredAnalysisRecord[]>;
}
type Executor = Pick<DatabaseConnection["db"], "select" | "insert">;
export function analysisReaderFor(db: SelectExecutor): AnalysisReader {
  return {
    getAnalysisSamples: (userId, gameId, limit, afterPly) =>
      db
        .select()
        .from(gameAnalysisSamples)
        .where(
          and(
            eq(gameAnalysisSamples.userId, userId),
            eq(gameAnalysisSamples.gameId, gameId),
            afterPly === undefined ? undefined : gt(gameAnalysisSamples.ply, afterPly),
          ),
        )
        .orderBy(asc(gameAnalysisSamples.ply))
        .limit(limit),
  };
}

export function analysisTransactionFor(db: Executor): AnalysisTransaction {
  return {
    lockAnalysisSamples: (userId, gameId, plies) =>
      db
        .select()
        .from(gameAnalysisSamples)
        .where(
          and(
            eq(gameAnalysisSamples.userId, userId),
            eq(gameAnalysisSamples.gameId, gameId),
            inArray(gameAnalysisSamples.ply, plies),
          ),
        )
        .orderBy(asc(gameAnalysisSamples.ply))
        .for("update"),
    // The authorized account/game lock serializes absent rows as well as replacements.
    async saveAnalysisSamples(samples) {
      const saved = await db
        .insert(gameAnalysisSamples)
        .values(samples)
        .onConflictDoUpdate({
          target: [gameAnalysisSamples.userId, gameAnalysisSamples.gameId, gameAnalysisSamples.ply],
          set: {
            profileId: sql`excluded.profile_id`,
            depth: sql`excluded.depth`,
            durationMs: sql`excluded.duration_ms`,
            centipawns: sql`excluded.centipawns`,
            mateWinner: sql`excluded.mate_winner`,
            mateMoves: sql`excluded.mate_moves`,
            recordedAt: sql`clock_timestamp()`,
          },
        })
        .returning();
      if (saved.length !== samples.length) throw new Error("Analysis persistence failed");

      return saved;
    },
  };
}
