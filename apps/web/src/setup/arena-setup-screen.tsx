import type { AiGameConfiguration, ChessColor, GameDetails } from "@neurochess/contracts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { useLinkClickHandler, useLocation } from "react-router";

import { providerFailureMessage } from "../api/ai-messages";
import type { SavedCredentialChoices } from "../arena/setup/credential-source";
import { SeatSetup } from "../arena/setup/seat-setup";
import { AccountAccess } from "../auth/account-access";
import { PieceIcon } from "../board/piece-icon";
import { AppNavigation } from "../shell/app-navigation";
import { AppShell } from "../shell/app-shell";
import { PageLayout } from "../shell/page-layout";
import { Button } from "../ui/button";
import { Select } from "../ui/select";

import {
  type SetupApi,
  SetupController,
  type SetupCredentials,
  type SetupEntry,
} from "./controller";
import {
  configuredSeat,
  parameterErrors,
  selectedModel,
  type SetupIssue,
  validateSetup,
} from "./state";

/** The page owner supplies the credential lifetime and takes responsibility for the created game. */
export function ArenaSetupScreen({
  api,
  credentials,
  onCreated,
  onReturnToGame,
  savedCredentials,
  entry,
  draft,
  onRetry,
}: {
  readonly api: SetupApi;
  readonly credentials: SetupCredentials;
  readonly onCreated: (game: GameDetails) => void;
  readonly onReturnToGame: (gameId: string) => void;
  readonly savedCredentials?: SavedCredentialChoices;
  readonly entry: SetupEntry;
  readonly draft?: AiGameConfiguration | undefined;
  readonly onRetry: () => void;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const skipToSetup = useLinkClickHandler(
    { pathname: location.pathname, search: location.search, hash: "#arena-setup" },
    { preventScrollReset: true },
  );
  const [controller] = useState(() => new SetupController(api, credentials));
  const [initialEntry] = useState(entry);
  const heading = useRef<HTMLHeadingElement>(null);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [stackedSeats, setStackedSeats] = useState(true);
  const observeColumns = useCallback((grid: HTMLDivElement | null) => {
    if (!grid || typeof ResizeObserver === "undefined") return;
    const measure = () =>
      setStackedSeats(getComputedStyle(grid).gridTemplateColumns.split(" ").length === 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const disconnect = controller.connect(initialEntry, draft);
    if (draft && controller.getSnapshot().phase === "editing") heading.current?.focus();
    return disconnect;
  }, [controller, initialEntry, draft]);
  useEffect(() => {
    if (savedCredentials?.phase === "ready") {
      controller.updateSavedCredentials(savedCredentials.credentials);
    }
  }, [controller, savedCredentials?.phase, savedCredentials?.credentials]);
  const shell = {
    mainId: "arena-setup",
    skipLabel: t("app.skipLink"),
    onSkip(event: React.MouseEvent<HTMLAnchorElement>) {
      // Keep an identifiable history entry for this form's skip link.
      // Native fragment entries can all receive the router key "default".
      if (location.hash === "#arena-setup") return;
      skipToSetup(event);
      if (event.defaultPrevented) {
        const main = document.getElementById("arena-setup");
        main?.focus({ preventScroll: true });
        main?.scrollIntoView({ block: "start" });
      }
    },
    context: <AccountAccess />,
    navigation: <AppNavigation page="arena" />,
  };
  const { existingGameId, existingConfiguration } = state;
  if (state.phase === "conflict" && existingGameId) {
    const title = t("setup.inProgressTitle");
    return (
      <AppShell {...shell} footer={t("match.private")} announcement={title}>
        <PageLayout title={title}>
          {existingConfiguration ? (
            <div className="grid min-w-0 gap-3 wrap-anywhere">
              <p className="text-label">{t(`history.modes.${existingConfiguration.mode}`)}</p>
              {existingConfiguration.mode !== "human_vs_human" ? (
                <dl className="grid gap-3">
                  {(["white", "black"] as const).map((color) => {
                    const seat = existingConfiguration.seats[color];
                    return (
                      <div key={color}>
                        <dt className="text-label text-text-secondary">{t(`players.${color}`)}</dt>
                        <dd>
                          {seat.type === "human" ? (
                            t("setup.humanSeat")
                          ) : (
                            <>
                              {t(`setup.providers.${seat.provider}`)} · {seat.modelId}
                              {(["temperature", "reasoningEffort", "maxOutputTokens"] as const).map(
                                (name) =>
                                  seat.parameters[name] !== undefined ? (
                                    <span className="block text-text-secondary" key={name}>
                                      {t(`setup.parameters.${name}`)} · {seat.parameters[name]}
                                    </span>
                                  ) : null,
                              )}
                            </>
                          )}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              ) : null}
            </div>
          ) : null}
          <p className="text-caption wrap-anywhere text-text-secondary">
            {t("history.gameReference", { gameId: existingGameId })}
          </p>
          <Button
            variant="primary"
            className="justify-self-start"
            onClick={() => onReturnToGame(existingGameId)}
          >
            {t("setup.returnToGame")}
          </Button>
        </PageLayout>
      </AppShell>
    );
  }
  const { configuration, blockingColor } = validateSetup(state);
  const ready = state.phase === "editing" && configuration !== null;

  function issueMessage(issue: SetupIssue): string {
    switch (issue.code) {
      case "rate_limited":
        return t("notices.rateLimited");
      case "unavailable":
        return t("setup.unavailable");
      case "access":
        return t("setup.accessLost");
      case "key_format":
        return t("setup.keyInvalid");
      case "creation_uncertain":
        return t("setup.creationUncertain");
      default:
        return providerFailureMessage(issue, t);
    }
  }
  const seatMessage = (color: ChessColor) => {
    if (state.mode === "ai_vs_human" && state.humanColor === color) return t("setup.humanSeat");
    const seat = state.seats[color];
    if (savedCredentials && seat.issue?.code === "provider_auth") {
      return t("credentials.unavailable");
    }
    if (seat.issue) return issueMessage(seat.issue);
    if (seat.discovery === "loading") return t("setup.loading");
    if (selectedModel(seat)?.capabilities.moveGeneration === "unsupported") {
      return t("setup.capability.unsupported");
    }
    if (seat.modelId) return t("setup.selected");
    if (seat.discovery === "loaded") {
      if (!seat.models.length) return t("setup.empty");
      if (seat.candidate) return t("setup.rematchChoose", { model: seat.candidate.modelId });
      return t(
        seat.models.every((model) => model.capabilities.moveGeneration === "unsupported")
          ? "setup.noPlayableModels"
          : "setup.loaded",
      );
    }
    if (seat.keyReady) return t("setup.loadSeatModels");
    if (savedCredentials) return t("credentials.enterOrChooseKey");
    return t("setup.discoveryHint");
  };
  function setupStatus() {
    if (state.issue) return issueMessage(state.issue);
    if (state.phase === "checking") return t("setup.checking");
    if (state.phase === "creating") return t("setup.creating");
    if (state.phase === "handed-off") return t("setup.created");
    if (!blockingColor) return t("setup.ready");
    const seat = state.seats[blockingColor];
    const color = t(`players.${blockingColor}`);
    const field = parameterErrors(seat)[0];
    if (field) {
      const capability = selectedModel(seat)?.capabilities.parameters[field];
      if (capability && "min" in capability) {
        const bounds = { color, min: capability.min, max: capability.max };
        if (field === "temperature") return t("setup.fixTemperature", bounds);
        return t(
          Number.isInteger(Number(seat.parameters.maxOutputTokens))
            ? "setup.fixOutputTokens"
            : "setup.fixWholeOutputTokens",
          bounds,
        );
      }
      return t("setup.fixReasoningEffort", { color });
    }
    return t("setup.seatHint", { color, reason: seatMessage(blockingColor) });
  }
  const canRecheck = state.unconfirmedStart && state.phase === "editing";
  const status = canRecheck ? `${t("setup.creationPending")} ${setupStatus()}` : setupStatus();
  const seatAnnouncements = (["white", "black"] as const).map((color) =>
    t("setup.seatHint", { color: t(`players.${color}`), reason: seatMessage(color) }),
  );
  const announcement = [status, ...seatAnnouncements.filter((message) => message !== status)].join(
    " ",
  );

  return (
    <AppShell {...shell} footer={t("setup.footer")} announcement={announcement}>
      <PageLayout
        title={t("setup.title")}
        headingRef={heading}
        description={t(state.mode === "ai_vs_ai" ? "setup.description" : "setup.humanDescription")}
        width={state.mode === "ai_vs_ai" ? "wide" : "form"}
      >
        <form
          className="grid min-w-0 gap-6"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void controller.start().then((game) => {
              if (game) onCreated(game);
            });
          }}
        >
          <div className="flex min-w-0 flex-wrap items-start gap-4 border-b border-divider pb-6">
            <label className="grid max-w-sm min-w-0 flex-[1_1_16rem] gap-2 text-label">
              {t("setup.gameMode")}
              <Select
                value={state.mode}
                aria-disabled={state.phase !== "editing"}
                onChange={(event) =>
                  controller.setMode(
                    event.target.value === "ai_vs_human" ? "ai_vs_human" : "ai_vs_ai",
                  )
                }
              >
                <option value="ai_vs_ai">{t("setup.mode")}</option>
                <option value="ai_vs_human">{t("setup.humanMode")}</option>
              </Select>
            </label>
            {state.mode === "ai_vs_human" ? (
              <>
                <label className="grid max-w-sm min-w-0 flex-[1_1_10rem] gap-2 text-label">
                  {t("setup.yourColor")}
                  <Select
                    value={state.humanColor}
                    aria-disabled={state.phase !== "editing"}
                    onChange={(event) =>
                      controller.setHumanColor(event.target.value === "black" ? "black" : "white")
                    }
                  >
                    <option value="white">{t("players.white")}</option>
                    <option value="black">{t("players.black")}</option>
                  </Select>
                </label>
                <fieldset className="grid min-w-0 flex-[1_1_16rem] gap-2">
                  <legend className="sr-only">{t(`players.${state.humanColor}`)}</legend>
                  <div className="flex items-center gap-2 text-label font-semibold">
                    <PieceIcon color={state.humanColor} kind="k" className="size-6 shrink-0" />
                    <span>
                      {t(`players.${state.humanColor}`)} · <span>{t("setup.humanSeat")}</span>
                    </span>
                  </div>
                  <p className="text-label text-text-secondary">{t("setup.humanHint")}</p>
                </fieldset>
              </>
            ) : null}
          </div>
          {!savedCredentials ? (
            <p className="text-label text-text-secondary">{t("credentials.guestHint")}</p>
          ) : null}
          <div
            ref={observeColumns}
            className={
              state.mode === "ai_vs_ai"
                ? "grid min-w-0 gap-6 lg:grid-cols-2 lg:gap-8"
                : "grid w-full max-w-xl min-w-0 gap-6"
            }
          >
            {(["white", "black"] as const).map((color) => {
              const seat = state.seats[color];
              if (state.mode === "ai_vs_human" && state.humanColor === color) {
                return null;
              }
              return (
                <SeatSetup
                  key={color}
                  color={color}
                  {...seat}
                  previousModel={seat.candidate?.modelId}
                  canFinish={
                    state.mode === "ai_vs_ai" && stackedSeats && configuredSeat(seat) !== null
                  }
                  disabled={state.phase !== "editing"}
                  loading={seat.discovery === "loading"}
                  loaded={seat.discovery === "loaded"}
                  keyInvalid={
                    seat.issue?.code === "key_format" || seat.issue?.code === "provider_auth"
                  }
                  invalidParameters={parameterErrors(seat)}
                  message={seatMessage(color)}
                  error={seat.issue !== null}
                  onProvider={(provider) => controller.setProvider(color, provider)}
                  onKey={(value) => controller.setKey(color, value)}
                  {...(savedCredentials ? { savedCredentials } : {})}
                  onCredential={(value) => controller.setCredential(color, value)}
                  onKeyBlur={() => controller.validateKey(color)}
                  onDiscover={() => void controller.discover(color)}
                  onModel={(model) => controller.setModel(color, model)}
                  onParameter={(name, value) => controller.setParameter(color, name, value)}
                />
              );
            })}
          </div>
          <div
            className={`grid gap-4 border-t border-divider pt-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center ${state.mode === "ai_vs_human" ? "max-w-xl" : ""}`}
          >
            <div className="grid gap-2">
              <p className="text-body">{t("setup.standardPosition")}</p>
              <p id="setup-status" className="text-body text-text-secondary">
                {status}
              </p>
              {canRecheck ? (
                <Button
                  variant="secondary"
                  className="justify-self-start"
                  onClick={() => void controller.checkExisting()}
                >
                  {t("setup.checkAgain")}
                </Button>
              ) : null}
            </div>
            {state.phase === "unavailable" ? (
              <Button
                variant="primary"
                onClick={() => {
                  if (!state.unconfirmedStart) onRetry();
                  else void controller.checkExisting();
                }}
              >
                {t("setup.checkAgain")}
              </Button>
            ) : (
              <Button
                type="submit"
                variant="primary"
                aria-disabled={!ready}
                aria-describedby="setup-status"
              >
                {t(state.phase === "creating" ? "setup.creating" : "setup.start")}
              </Button>
            )}
          </div>
        </form>
      </PageLayout>
    </AppShell>
  );
}
