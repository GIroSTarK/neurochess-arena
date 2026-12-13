import type { TFunction } from "i18next";

import { type AnalysisScore, PROFILE_ID } from "../../analysis/protocol";
import type { EvaluationPly } from "../../gameplay/analysis-controller";

export function profileNotice(ply: EvaluationPly, t: TFunction, obsolete = false) {
  if (!ply.sample) return null;
  if (ply.sample.profileId === PROFILE_ID) return obsolete ? t("analysis.otherProfile") : null;
  return t(ply.status === "ready" ? "analysis.newerProfile" : "analysis.otherProfile");
}

export function evaluationScore(score: AnalysisScore, t: TFunction, language: string): string {
  if (score.kind === "mate") {
    return t(score.moves === 0 ? "analysis.checkmate" : "analysis.mate", {
      color: t(`players.${score.winner}`),
      count: score.moves,
    });
  }
  const value = new Intl.NumberFormat(language, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    signDisplay: "exceptZero",
  }).format(score.value / 100);
  return t(score.value === 0 ? "analysis.equal" : "analysis.advantage", {
    value,
    color: t(`players.${score.value > 0 ? "white" : "black"}`),
  });
}
