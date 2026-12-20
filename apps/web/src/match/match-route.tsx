import type { AiGameConfiguration } from "@neurochess/contracts";
import { useLayoutEffect, useRef } from "react";
import { useLocation, useRevalidator } from "react-router";

import { createMatchApi } from "../api/ai-client";
import { clientFor, type PublicIdentity } from "../api/identity";
import { useAppRoute } from "../routing/route-context";
import { useGameRouteController } from "../routing/use-game-route-controller";

import { MatchController } from "./controller";
import { MatchScreen } from "./match-screen";
import type { MatchRouteData } from "./route-data";

export function MatchRoute({
  apiBaseUrl,
  identity,
  result,
}: {
  readonly apiBaseUrl: string;
  readonly identity: PublicIdentity;
  readonly result: MatchRouteData | null;
}) {
  const revalidator = useRevalidator();
  const location = useLocation();
  const { navigation: routes } = useAppRoute();
  const pending = useRef<{ draft: AiGameConfiguration; key?: string } | null>(null);
  useLayoutEffect(() => {
    const clear = () => {
      pending.current = null;
    };
    const unsubscribe = routes.subscribe((destination) => {
      const handoff = pending.current;
      if (!handoff) return;
      if (
        destination.pathname !== "/" ||
        destination.search ||
        !destination.key ||
        (handoff.key && handoff.key !== destination.key)
      ) {
        clear();
      } else handoff.key = destination.key;
    });
    identity.signal.addEventListener("abort", clear);
    window.addEventListener("pagehide", clear);
    return () => {
      clear();
      unsubscribe();
      identity.signal.removeEventListener("abort", clear);
      window.removeEventListener("pagehide", clear);
    };
  }, [routes, identity.signal]);
  const { controller, stopped, departing, retry } = useGameRouteController(
    "arena",
    (navigation) =>
      new MatchController(createMatchApi(clientFor(apiBaseUrl, identity)), undefined, {
        ...navigation,
        setup: (draft) => {
          pending.current = draft && !identity.signal.aborted ? { draft } : null;
          navigation.setup();
        },
      }),
    (controller) => {
      const entry = result?.data?.entry;
      const handoff = pending.current;
      pending.current = null;
      if (entry && entry.kind !== "handoff") {
        const draft =
          entry.kind === "setup" &&
          !entry.existingGameId &&
          !entry.issue &&
          handoff?.key === location.key &&
          !identity.signal.aborted
            ? handoff.draft
            : undefined;
        void controller.enter(entry, draft);
      }
    },
    identity.signal,
    {
      data: result,
      refresh: () => {
        void revalidator.revalidate();
      },
    },
  );
  const entry = result?.data?.entry;
  const accessDenied = entry?.kind === "unavailable" && entry.code === "access";
  useLayoutEffect(() => {
    // A fresh denial revokes the visible private view even when ordinary
    // revalidation would leave the live controller's newer snapshot alone.
    if (accessDenied && !stopped) void controller.enter({ kind: "unavailable", code: "access" });
  }, [controller, accessDenied, stopped]);
  return (
    <MatchScreen
      controller={controller}
      identity={identity}
      stopped={stopped}
      departing={departing}
      onRetry={retry}
      entry={result?.data ?? null}
    />
  );
}
