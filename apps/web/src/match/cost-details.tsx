import type { CostEstimate, ModelInvocation } from "@neurochess/contracts";
import { useTranslation } from "react-i18next";

import { formatUsd } from "./cost-format";
import { type CostSummary, costTotals } from "./telemetry";

function CostCoverage({
  cost,
  attempts,
}: {
  readonly cost: CostSummary;
  readonly attempts: number;
}) {
  const { t, i18n } = useTranslation();
  return (
    <>
      {cost.knownAmount !== null ? (
        <div className="font-mono wrap-anywhere">
          {t("telemetry.knownCost", { value: formatUsd(cost.knownAmount, i18n.language) })}
        </div>
      ) : null}
      <div className="text-text-secondary">
        {t("telemetry.costCoverage", { reported: cost.reported, count: attempts })}
      </div>
    </>
  );
}

export function PartialTurnCost({ attempts }: { readonly attempts: readonly ModelInvocation[] }) {
  const cost = costTotals(attempts);
  if (cost.amount !== null || cost.knownAmount === null) return null;
  return <CostCoverage cost={cost} attempts={attempts.length} />;
}

export function CostValue({
  cost,
  attempts,
}: {
  readonly cost: CostSummary;
  readonly attempts: number;
}) {
  const { t, i18n } = useTranslation();
  return (
    <>
      <div className="font-mono wrap-anywhere">
        {cost.amount === null ? t("telemetry.unavailable") : formatUsd(cost.amount, i18n.language)}
      </div>
      {cost.reasons.map((reason) => (
        <div key={reason} className="text-text-secondary">
          {t(`telemetry.costReasons.${reason}`)}
        </div>
      ))}
      {cost.amount === null ? <CostCoverage cost={cost} attempts={attempts} /> : null}
    </>
  );
}

export function AttemptCost({ cost }: { readonly cost: CostEstimate }) {
  const { t, i18n } = useTranslation();
  return (
    <div className="col-span-full min-w-0">
      <dt className="text-text-secondary">{t("telemetry.estimatedCost")}</dt>
      <dd className="font-mono wrap-anywhere">
        {cost.status === "estimated"
          ? formatUsd(cost.amount, i18n.language)
          : t("telemetry.unavailable")}
      </dd>
      {cost.status === "unavailable" ? (
        <dd className="text-text-secondary">{t(`telemetry.costReasons.${cost.reason}`)}</dd>
      ) : null}
    </div>
  );
}
