import type { GameDetails, GameInvocations } from "@neurochess/contracts";
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../ui/button";

import { CostValue } from "./cost-details";
import { operationalTotals } from "./telemetry";
import { TelemetryStatus } from "./telemetry-status";

type Totals = ReturnType<typeof operationalTotals>;

function Comparison({
  details,
  records,
  recordedMoveCount,
  headingId,
}: {
  readonly details: GameDetails;
  readonly records: GameInvocations;
  readonly recordedMoveCount: number;
  readonly headingId: string;
}) {
  const { t, i18n } = useTranslation();
  const number = new Intl.NumberFormat(i18n.language);
  const game = operationalTotals(details, records, recordedMoveCount);
  const seats = (["white", "black"] as const).map((color) => {
    const seat = details.configuration?.seats[color];
    return {
      color,
      seat,
      totals:
        seat?.type === "human"
          ? null
          : operationalTotals(details, records, recordedMoveCount, color),
    };
  });
  const measurements = [
    {
      name: "cost",
      label: t("telemetry.estimatedCostUsd"),
      render: (totals: Totals) => <CostValue cost={totals.cost} attempts={totals.attempts} />,
    },
    ...game.metrics.map(({ name }) => ({
      name,
      label: t(name === "inferenceMs" ? "telemetry.totalDuration" : `telemetry.${name}`),
      render: (totals: Totals) => {
        const { value = null, reported = 0 } =
          totals.metrics.find((metric) => metric.name === name) ?? {};
        if (value === null) {
          return (
            <>
              <div className="font-mono">{t("telemetry.unavailable")}</div>
              <div className="text-text-secondary">
                {t("telemetry.coverage", { reported, count: totals.attempts })}
              </div>
            </>
          );
        }
        return (
          <span className="font-mono">
            {name === "inferenceMs"
              ? t("telemetry.milliseconds", { value: number.format(value) })
              : number.format(value)}
          </span>
        );
      },
    })),
  ];
  const attempts = {
    name: "attempts",
    label: t("telemetry.recordedAttempts"),
    render: (totals: Totals) => (
      <>
        <span className="font-mono">{number.format(totals.attempts)}</span>
        {totals.missingMoves > 0 ? (
          <div className="text-text-secondary">{t("telemetry.missingHistory")}</div>
        ) : null}
      </>
    ),
  };
  return (
    <>
      <table
        aria-labelledby={headingId}
        className="w-full table-fixed text-start text-label wrap-anywhere"
      >
        <thead>
          <tr className="border-b border-control-border">
            <th scope="col" className="py-2 text-start align-top">
              {t("telemetry.metric")}
            </th>
            {seats.map(({ color, seat }) => (
              <th key={color} scope="col" className="py-2 ps-2 text-end align-top">
                {t(`players.${color}`)}
                {seat ? (
                  <div className="text-caption font-normal text-text-secondary">
                    {seat.type === "ai"
                      ? `${t(`setup.providers.${seat.provider}`)} · ${seat.modelId}`
                      : t("telemetry.humanCost")}
                  </div>
                ) : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[attempts, ...measurements].map(({ name, label, render }) => (
            <tr key={name} className="border-b border-divider">
              <th scope="row" className="py-2 text-start align-top font-normal text-text-secondary">
                {label}
              </th>
              {seats.map(({ color, totals }) => (
                <td key={color} className="py-2 ps-2 text-end align-top">
                  {totals ? render(totals) : t("telemetry.notApplicable")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <section aria-label={t("telemetry.gameTotals")} className="grid min-w-0 gap-3">
        <h3 className="text-body font-semibold">{t("telemetry.gameTotals")}</h3>
        <p className="text-label">{t("telemetry.attemptCount", { count: game.attempts })}</p>
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-3 text-label wrap-anywhere">
          {measurements.map(({ name, label, render }) => (
            <div key={name} className={name === "cost" ? "col-span-full min-w-0" : "min-w-0"}>
              <dt className="text-text-secondary">{label}</dt>
              <dd>{render(game)}</dd>
            </div>
          ))}
        </dl>
        {game.missingMoves > 0 ? (
          <p className="text-label text-text-secondary">{t("telemetry.missingHistory")}</p>
        ) : null}
      </section>
    </>
  );
}

export function TelemetryPanel({
  details,
  records,
  loading,
  error,
  onRefresh,
  recordedMoveCount = details.snapshot.moves.length,
}: {
  readonly details: GameDetails;
  readonly records: GameInvocations | null;
  readonly loading: boolean;
  readonly error: boolean;
  readonly onRefresh: () => void;
  readonly recordedMoveCount?: number;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="grid min-w-0 gap-3">
      <h2 id={headingId} className="font-display text-section">
        {t("telemetry.compareSeats")}
      </h2>
      <TelemetryStatus
        hasRecords={Boolean(records)}
        loading={loading}
        error={error}
        stale={Boolean(records && records.version !== details.snapshot.version)}
      />
      {records ? (
        <Comparison
          details={details}
          records={records}
          recordedMoveCount={recordedMoveCount}
          headingId={headingId}
        />
      ) : null}
      <details>
        <summary className="min-h-target cursor-pointer py-3 text-label text-accent">
          {t("telemetry.methodology")}
        </summary>
        <div className="grid gap-2 text-label text-text-secondary">
          <p>{t("telemetry.includesAttempts")}</p>
          <p>{t("telemetry.estimateBasis")}</p>
        </div>
      </details>
      <Button variant="quiet" aria-disabled={loading} onClick={onRefresh}>
        {t("telemetry.refresh")}
      </Button>
    </section>
  );
}
