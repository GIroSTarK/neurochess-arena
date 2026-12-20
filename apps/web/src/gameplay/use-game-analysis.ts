import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";

import { clientFor, type PublicIdentity } from "../api/identity";

import { AnalysisBinding, type AnalysisPosition, type AnalysisSource } from "./analysis-binding";

export function useGameAnalysis<State>(
  source: AnalysisSource<State>,
  select: (state: State) => AnalysisPosition | null,
  authorize: (gameId: string, signal: AbortSignal) => Promise<void>,
  baseUrl: string,
  identity?: PublicIdentity,
) {
  const binding = useMemo(
    () =>
      new AnalysisBinding(source, select, {
        api: identity?.intent === "account" ? clientFor(baseUrl, identity).analysis : undefined,
        signal: identity?.signal,
        authorize,
      }),
    [source, select, authorize, baseUrl, identity],
  );
  useLayoutEffect(() => binding.connect(), [binding]);
  const view = useSyncExternalStore(binding.subscribe, binding.getSnapshot);
  return { view, onRetry: binding.retry, onRetrySave: binding.retryPersistence };
}
