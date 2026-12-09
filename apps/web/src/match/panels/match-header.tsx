import type { Ref } from "react";
import { useTranslation } from "react-i18next";

import { ArenaHeader } from "../../arena/arena-header";
import { Button } from "../../ui/button";
import { CostValue } from "../cost-details";
import type { MatchPresentation } from "../presentation";
import { TelemetryStatus } from "../telemetry-status";

export function MatchHeader({
  view,
  headingRef,
  onSetup,
  onViewAttempts,
}: {
  readonly view: MatchPresentation["header"];
  readonly headingRef?: Ref<HTMLHeadingElement>;
  readonly onSetup?: ((settings: "rematch" | "fresh") => void) | undefined;
  readonly onViewAttempts: () => void;
}) {
  const { t } = useTranslation();
  const loss = view.technicalLoss;
  return (
    <ArenaHeader
      title={view.title}
      headingRef={view.result ? headingRef : undefined}
      trailing={
        onSetup && (
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => onSetup("rematch")}>
              {t("match.setupRematch")}
            </Button>
            <Button variant="secondary" onClick={() => onSetup("fresh")}>
              {t("match.freshSetup")}
            </Button>
          </div>
        )
      }
      description={
        loss ? (
          <section aria-label={t("match.technicalLossDetails")} className="grid gap-2">
            <p className="font-semibold text-danger">{loss.cause}</p>
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-label">
              {loss.totals ? (
                <p>{t("telemetry.attemptCount", { count: loss.totals.attempts })}</p>
              ) : null}
              <dl className="min-w-0 text-text">
                <dt className="text-text-secondary">{t("match.gameEstimate")}</dt>
                <dd>
                  {loss.totals ? (
                    <CostValue cost={loss.totals.cost} attempts={loss.totals.attempts} />
                  ) : (
                    t(loss.error ? "telemetry.unavailable" : "telemetry.pending")
                  )}
                </dd>
              </dl>
              <Button variant="secondary" onClick={onViewAttempts}>
                {t("match.viewAttempts")}
              </Button>
            </div>
            {loss.totals && (loss.error || loss.loading) ? (
              <TelemetryStatus hasRecords loading={loss.loading} error={loss.error} stale={false} />
            ) : null}
          </section>
        ) : view.status ? null : (
          view.description
        )
      }
      score={
        view.result ? (
          <span data-testid="game-score" className="font-display text-title">
            <span className="sr-only">{view.result.scoreLabel}</span>
            <span aria-hidden="true">{view.result.score}</span>
          </span>
        ) : undefined
      }
    />
  );
}
