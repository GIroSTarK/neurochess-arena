import type { AiGameConfiguration, ChessColor } from "@neurochess/contracts";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { CredentialSource, type SavedCredentialChoices } from "../arena/setup/credential-source";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Icon } from "../ui/icon";
import { inputFieldClass } from "../ui/input-styles";
import { SecretInput } from "../ui/secret-input";

interface PausedCredentialsProps {
  readonly epoch: string;
  readonly paused: boolean;
  readonly seats: AiGameConfiguration["seats"];
  readonly keys: Readonly<Record<ChessColor, boolean>>;
  readonly rejectedColor: ChessColor | null;
  readonly disabled: boolean;
  readonly canContinue: boolean;
  readonly onKeyChange: (color: ChessColor, value: string) => void;
  readonly onResume: () => void;
  readonly children?: ReactNode;
  readonly notice?: ReactNode;
  readonly savedCredentials?: SavedCredentialChoices;
  readonly selections?: Readonly<Record<ChessColor, string>>;
  readonly onCredentialChange?: (color: ChessColor, value: string) => void;
}

interface Recovery {
  readonly epoch: string;
  readonly colors: readonly ChessColor[];
  readonly missing: boolean;
  readonly dismissed: boolean;
}

export function PausedCredentials(props: PausedCredentialsProps) {
  const { t } = useTranslation();
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  const current = props.paused && recovery?.epoch === props.epoch ? recovery : null;
  const needed = (["white", "black"] as const).filter(
    (color) =>
      props.seats[color].type === "ai" && (!props.keys[color] || props.rejectedColor === color),
  );

  // Latch the recovery fields for this paused revision: typing must not remove a now-ready field.
  if (props.paused && !current && needed.length > 0) {
    setRecovery({
      epoch: props.epoch,
      colors: needed,
      missing: needed.some((color) => !props.keys[color]),
      dismissed: true,
    });
  } else if (current && needed.some((color) => !current.colors.includes(color))) {
    setRecovery({ ...current, colors: [...new Set([...current.colors, ...needed])] });
  } else if (!props.paused && recovery) {
    setRecovery(null);
  }

  return (
    <>
      {current ? (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-3 border-l-2 border-warning bg-surface p-3 text-label">
            <p className="min-w-0 grow basis-60">
              {t(
                props.rejectedColor
                  ? props.savedCredentials
                    ? "credentials.unavailable"
                    : "match.keyRejected"
                  : needed.some((color) => !props.keys[color])
                    ? "match.keysRequired"
                    : "match.returnPaused",
              )}
            </p>
            <Button
              variant="secondary"
              aria-haspopup="dialog"
              onClick={(event) => {
                // WebKit pointer activation does not focus buttons; Dialog restores the active element.
                event.currentTarget.focus({ preventScroll: true });
                setRecovery({ ...current, dismissed: false });
              }}
            >
              {t("match.restoreKeys")}
            </Button>
          </div>
          <RecoveryForm
            key={current.epoch}
            {...props}
            recovery={current}
            onDismiss={() => setRecovery({ ...current, dismissed: true })}
          />
        </>
      ) : null}
      {props.children}
    </>
  );
}

function RecoveryForm({
  seats,
  keys,
  rejectedColor,
  disabled,
  canContinue,
  onKeyChange,
  onResume,
  recovery,
  onDismiss,
  notice,
  savedCredentials,
  selections,
  onCredentialChange,
}: PausedCredentialsProps & {
  readonly recovery: Recovery;
  readonly onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [interaction, setInteraction] = useState<
    Record<ChessColor, "pristine" | "editing" | "checked">
  >({
    white: "pristine",
    black: "pristine",
  });
  const [maskEpoch, setMaskEpoch] = useState(0);
  const usesSessionKey = (color: ChessColor) =>
    !selections?.[color] || selections[color] === "session";
  function fieldError(color: ChessColor) {
    if (rejectedColor === color && interaction[color] === "pristine") {
      return savedCredentials ? "credentials.unavailable" : "match.keyRejected";
    }
    if (usesSessionKey(color) && interaction[color] === "checked" && !keys[color]) {
      return "setup.keyInvalid";
    }
    return null;
  }
  const blockingColor =
    recovery.colors.find((color) => fieldError(color)) ??
    recovery.colors.find((color) => !keys[color]);
  const resumeHint =
    blockingColor &&
    t("setup.seatHint", {
      color: t(`players.${blockingColor}`),
      reason: t(
        fieldError(blockingColor) ??
          (savedCredentials ? "credentials.enterOrChooseKey" : "match.enterSeatKey"),
      ),
    });
  function dismiss() {
    setMaskEpoch((epoch) => epoch + 1);
    onDismiss();
  }
  return (
    <Dialog
      open={!recovery.dismissed}
      title={t(savedCredentials ? "credentials.recoveryTitle" : "match.reenterKeys")}
      description={t(
        savedCredentials
          ? rejectedColor
            ? "credentials.unavailable"
            : "credentials.recovery"
          : rejectedColor || !recovery.missing
            ? "match.rejectedKeyDescription"
            : "match.recoveryDescription",
      )}
      closeLabel={t("match.closeRecovery")}
      onCancel={dismiss}
    >
      <div className="mt-6 grid min-w-0 gap-6">
        {notice ? <p className="text-label text-warning">{notice}</p> : null}
        {recovery.colors.map((color) => {
          const seat = seats[color];
          if (seat.type !== "ai") return null;
          const error = fieldError(color);
          const errorId = `${id}-${color}-error`;
          return (
            <div key={color} className="grid min-w-0 gap-2 text-label">
              {savedCredentials ? (
                <CredentialSource
                  provider={seat.provider}
                  value={selections?.[color] ?? "session"}
                  saved={savedCredentials}
                  disabled={disabled}
                  errorId={error && !usesSessionKey(color) ? errorId : undefined}
                  label={`${t(`players.${color}`)} · ${t(`setup.providers.${seat.provider}`)} · ${t("credentials.source")}`}
                  onChange={(value) => {
                    setInteraction((current) => ({ ...current, [color]: "editing" }));
                    onCredentialChange?.(color, value);
                  }}
                />
              ) : null}
              {usesSessionKey(color) ? (
                <>
                  <label htmlFor={`${id}-${color}-key`}>
                    {t(`players.${color}`)} · {t(`setup.providers.${seat.provider}`)} ·{" "}
                    {t("setup.apiKey")}
                  </label>
                  <SecretInput
                    id={`${id}-${color}-key`}
                    aria-describedby={error ? `${id}-session ${errorId}` : `${id}-session`}
                    aria-invalid={Boolean(error)}
                    layout="icon"
                    maskEpoch={maskEpoch}
                    showLabel={t("match.showSeatKey", { color: t(`players.${color}`) })}
                    hideLabel={t("match.hideSeatKey", { color: t(`players.${color}`) })}
                    placeholder={t("match.keyPlaceholder")}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={4096}
                    className={`${inputFieldClass} w-full pr-12`}
                    readOnly={disabled}
                    aria-disabled={disabled}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      if (!value || interaction[color] === "pristine") {
                        setInteraction((current) => ({ ...current, [color]: "editing" }));
                      }
                      onKeyChange(color, value);
                    }}
                    onBlur={(event) => {
                      if (event.currentTarget.value) {
                        setInteraction((current) => ({ ...current, [color]: "checked" }));
                      }
                    }}
                  />
                </>
              ) : null}
              {error ? (
                <p id={errorId} className="text-danger">
                  {t(error)}
                </p>
              ) : null}
            </div>
          );
        })}
        {recovery.colors.some(usesSessionKey) ? (
          <div id={`${id}-session`} className="grid gap-1 text-label text-text-secondary">
            <p className="font-semibold">{t("setup.sessionOnly")}</p>
            <p>{t("setup.sessionOnlyHint")}</p>
          </div>
        ) : null}
        <div className="grid gap-2">
          {resumeHint ? (
            <p id={`${id}-resume-hint`} className="text-label text-text-secondary">
              {resumeHint}
            </p>
          ) : null}
          <Button
            variant="primary"
            className="flex-wrap"
            aria-label={t("match.resumeGame")}
            aria-disabled={disabled || !canContinue || Boolean(blockingColor)}
            aria-describedby={resumeHint ? `${id}-resume-hint` : undefined}
            onClick={onResume}
          >
            <Icon path="m8 5 10 7-10 7z" />
            {t("lifecycle.resume")}
          </Button>
          <Button variant="quiet" onClick={dismiss}>
            {t("match.keepPaused")}
          </Button>
          <p className="text-center text-label text-text-muted">{t("match.returnPaused")}</p>
        </div>
      </div>
    </Dialog>
  );
}
