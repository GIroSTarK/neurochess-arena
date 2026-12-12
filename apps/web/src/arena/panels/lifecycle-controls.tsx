import type { ChessColor } from "@neurochess/contracts";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../ui/button";
import { ConfirmDialog } from "../../ui/confirm-dialog";
import { cx } from "../../ui/cx";
import { Icon } from "../../ui/icon";
import { StableText } from "../../ui/stable-text";
import { resignationConfirmation } from "../resignation";
import { type BoardInspectionProps, useBoardInspection } from "../use-board-inspection";

type Confirmation = { action: "abort" } | { action: "resign"; losingColor: ChessColor };

interface PendingConfirmation {
  readonly epoch: string;
  readonly action: Confirmation;
}

export interface LifecycleControlsProps {
  readonly paused: boolean;
  readonly disabled: boolean;
  readonly epoch: string;
  readonly onTogglePause: () => void;
  readonly onAbort: () => void;
  readonly onResign: (losingColor: ChessColor) => void;
  readonly abortDescription: string;
  readonly boardTools: BoardInspectionProps;
}

export function LifecycleControls({
  paused,
  disabled,
  epoch,
  onTogglePause,
  onAbort,
  onResign,
  abortDescription,
  boardTools,
}: LifecycleControlsProps) {
  const { t } = useTranslation();
  const resignations = [
    { color: "white", label: t("lifecycle.resignWhite") },
    { color: "black", label: t("lifecycle.resignBlack") },
  ] as const;
  // Equal label reservations keep the gaps between compact resignation buttons identical.
  const resignationLabels = resignations.map(({ label }) => label);
  const { flipButton, helpButton, descriptions } = useBoardInspection(boardTools, {
    flipVariant: "secondary",
    flipClassName: "lg:@lg/controls:col-start-2 lg:@lg/controls:row-start-1",
    helpClassName:
      "max-lg:border-control-border max-lg:bg-surface max-lg:text-text lg:@lg/controls:col-start-3 lg:@lg/controls:row-start-3 lg:@lg/controls:justify-self-start",
  });
  const [pendingConfirmation, setConfirmation] = useState<PendingConfirmation | null>(null);
  // A revision change or a command lock invalidates confirmation without replacing its trigger.
  const confirmation =
    !disabled && pendingConfirmation?.epoch === epoch ? pendingConfirmation.action : null;
  if (pendingConfirmation !== null && confirmation === null) setConfirmation(null);

  function confirm(action: Confirmation) {
    if (!disabled) setConfirmation({ epoch, action });
  }

  return (
    <div className="@container/controls mt-6" aria-label={t("lifecycle.controls")} role="group">
      <div className="grid grid-cols-1 gap-2 @min-[18rem]:grid-cols-2 lg:@lg/controls:grid-cols-3 lg:@lg/controls:gap-y-3">
        <Button
          padding="compact"
          variant="primary"
          aria-disabled={disabled}
          className="lg:@lg/controls:col-start-1 lg:@lg/controls:row-start-1"
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            if (!disabled) onTogglePause();
          }}
        >
          <Icon path={paused ? "M8 5v14l11-7z" : "M9 5v14M15 5v14"} />
          <StableText
            value={t(paused ? "lifecycle.resume" : "lifecycle.pause")}
            variants={[t("lifecycle.pause"), t("lifecycle.resume")]}
            align="center"
          />
        </Button>
        {flipButton}
        {resignations.map(({ color, label }, index) => (
          <Button
            key={color}
            padding="compact"
            variant="quiet"
            className={cx(
              "max-lg:border-control-border max-lg:bg-surface max-lg:text-text lg:@lg/controls:row-start-3 lg:@lg/controls:justify-self-start",
              index === 0 ? "lg:@lg/controls:col-start-1" : "lg:@lg/controls:col-start-2",
            )}
            aria-disabled={disabled}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              confirm({ action: "resign", losingColor: color });
            }}
          >
            <Icon path="M5 21V4m0 1c5-4 9 4 14 0v10c-5 4-9-4-14 0" />
            <StableText value={label} variants={resignationLabels} align="center" />
          </Button>
        ))}
        {helpButton}
        <Button
          padding="compact"
          variant="quiet-danger"
          aria-disabled={disabled}
          className="max-lg:border-control-border max-lg:bg-surface lg:@lg/controls:col-start-3 lg:@lg/controls:row-start-1"
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            confirm({ action: "abort" });
          }}
        >
          <Icon path="M6 6h12v12H6z" />
          <span className="min-w-0">{t("lifecycle.abort")}</span>
        </Button>
        <span
          className="col-span-full col-start-1 row-start-2 hidden h-px bg-divider lg:@lg/controls:block"
          aria-hidden="true"
        />
      </div>
      {descriptions}
      {confirmation ? (
        <ConfirmDialog
          {...(confirmation.action === "abort"
            ? {
                title: t("lifecycle.abortTitle"),
                description: abortDescription,
                confirmLabel: t("lifecycle.confirmAbort"),
              }
            : resignationConfirmation(confirmation.losingColor, t))}
          cancelLabel={t("actions.cancel")}
          actionsClassName="my-4 flex flex-wrap gap-3"
          buttonClassName="flex-[1_1_8rem]"
          onCancel={() => setConfirmation(null)}
          onConfirm={() => {
            setConfirmation(null);
            if (confirmation.action === "abort") onAbort();
            else onResign(confirmation.losingColor);
          }}
        />
      ) : null}
    </div>
  );
}
