import type { GameSnapshot } from "@neurochess/contracts";
import { useTranslation } from "react-i18next";

import { PROFILE_ID } from "../../analysis/protocol";
import type { EvaluationPly } from "../../gameplay/analysis-controller";
import { Button } from "../../ui/button";

import { evaluationScore } from "./evaluation-copy";

export function EvaluationGraph({
  plies,
  selectedPly,
  moves,
  onSelect,
}: {
  readonly plies: readonly EvaluationPly[];
  readonly selectedPly: number;
  readonly moves: GameSnapshot["moves"];
  readonly onSelect?: ((ply: number) => void) | undefined;
}) {
  const { t, i18n } = useTranslation();
  let extent = 100;
  for (const ply of plies) {
    if (ply.sample?.score.kind === "cp") {
      extent = Math.max(extent, Math.abs(ply.sample.score.value));
    }
  }
  const lastPly = plies.length - 1;
  const x = (ply: number) => (ply / Math.max(1, lastPly)) * 100;
  // The three score labels sit at the centers of equal-height grid rows.
  const y = (score: number) => 50 - (score / extent) * (100 / 3);
  const segments: string[][] = [];
  const matePlies: number[] = [];
  let segment: string[] = [];
  plies.forEach((ply, index) => {
    if (ply.sample?.score.kind === "cp") segment.push(`${x(index)},${y(ply.sample.score.value)}`);
    else {
      if (ply.sample?.score.kind === "mate") matePlies.push(index);
      if (segment.length > 1) segments.push(segment);
      segment = [];
    }
  });
  if (segment.length > 1) segments.push(segment);
  const label = (ply: number) =>
    ply === 0 ? t("analysis.initial") : t("analysis.ply", { ply, move: moves[ply - 1]?.san ?? "" });
  const selectedSample = plies[selectedPly]?.sample;
  const selectedValue = t("analysis.selectedValue", {
    position: label(selectedPly),
    evaluation: selectedSample
      ? evaluationScore(selectedSample.score, t, i18n.language)
      : t("analysis.unknown"),
  });
  return (
    <section className="grid min-w-0 gap-3" aria-label={t("analysis.graph")}>
      <h2 className="font-display text-section">{t("analysis.graph")}</h2>
      <p className="text-caption text-text-secondary">{t("analysis.scale")}</p>
      <div
        role="img"
        aria-label={t("analysis.graphDescription")}
        className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-2 pr-1 text-caption text-text-secondary"
      >
        {matePlies.length > 0 ? (
          <>
            <span className="text-right">{t("analysis.mateAxis")}</span>
            <svg className="h-[1lh] w-full overflow-visible stroke-warning">
              {matePlies.map((ply) => (
                <line
                  key={ply}
                  x1={`${x(ply)}%`}
                  x2={`${x(ply)}%`}
                  y1="15%"
                  y2="85%"
                  strokeWidth="2"
                  data-testid="evaluation-mate"
                />
              ))}
            </svg>
          </>
        ) : null}
        <div className="grid grid-rows-3 items-center text-right">
          <span>+{extent / 100}</span>
          <span>0</span>
          <span>−{extent / 100}</span>
        </div>
        <svg className="aspect-[3/1] min-h-24 w-full overflow-visible text-accent">
          <line x1="0" x2="100%" y1="50%" y2="50%" className="stroke-control-border" />
          <svg viewBox="0 0 100 100" preserveAspectRatio="none">
            {segments.map((points, index) => (
              <polyline
                key={index}
                points={points.join(" ")}
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          {plies.map((ply, index) =>
            ply.sample?.score.kind === "cp" ? (
              <circle
                key={index}
                cx={`${x(index)}%`}
                cy={`${y(ply.sample.score.value)}%`}
                r="3"
                fill="currentColor"
              />
            ) : null,
          )}
          <line
            x1={`${x(selectedPly)}%`}
            x2={`${x(selectedPly)}%`}
            y1="0"
            y2="95%"
            className="stroke-text"
            strokeDasharray="4 4"
            data-testid="evaluation-marker"
            data-ply={selectedPly}
          />
        </svg>
        <div className="col-start-2 flex justify-between">
          <span>0</span>
          {lastPly > 0 ? <span>{lastPly}</span> : null}
        </div>
      </div>
      {onSelect && plies.length > 1 ? (
        <label className="grid gap-2 text-label">
          {t("analysis.position")}
          <input
            type="range"
            min={0}
            max={plies.length - 1}
            value={selectedPly}
            aria-valuetext={selectedValue}
            onChange={(event) => onSelect(Number(event.target.value))}
            className="min-h-target w-full accent-accent"
          />
        </label>
      ) : null}
      <p className="text-label" data-testid="evaluation-selected">
        {selectedValue}
      </p>
      <details>
        <summary className="min-h-target cursor-pointer py-3 text-label text-accent">
          {t("analysis.values")}
        </summary>
        <table className="w-full table-fixed text-left text-caption wrap-anywhere">
          <caption className="sr-only">{t("analysis.values")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("analysis.position")}</th>
              <th scope="col">{t("analysis.value")}</th>
              <th scope="col">{t("analysis.details")}</th>
            </tr>
          </thead>
          <tbody>
            {plies.map((ply, index) => (
              <tr
                key={index}
                aria-current={index === selectedPly ? "true" : undefined}
                className="border-t border-divider align-top aria-current:bg-surface-raised"
              >
                <th scope="row" className="py-2 wrap-anywhere">
                  {onSelect ? (
                    <Button
                      variant="quiet"
                      onClick={() => onSelect(index)}
                      aria-current={index === selectedPly ? "step" : undefined}
                    >
                      {label(index)}
                    </Button>
                  ) : (
                    label(index)
                  )}
                </th>
                <td className="px-1 py-2 wrap-anywhere">
                  {ply.sample
                    ? evaluationScore(ply.sample.score, t, i18n.language)
                    : t(`analysis.states.${ply.status}`)}
                </td>
                <td className="py-2 wrap-anywhere">
                  {ply.sample ? (
                    <>
                      {t("analysis.provenance", {
                        profile: ply.sample.profileId,
                        depth: ply.sample.depth,
                      })}
                      <br />
                      {ply.sample.profileId !== PROFILE_ID ? t("analysis.older") : null}
                      <br />
                      {t(`analysis.saved.${ply.saved}`)}
                    </>
                  ) : (
                    t("analysis.unknown")
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
