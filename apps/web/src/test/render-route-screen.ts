import type { ReactElement } from "react";
import { afterEach } from "vitest";

import { createAuthApi } from "../api/auth-client";
import { RouteNavigation } from "../routing/route-navigation";
import { RouteRuntime } from "../routing/route-runtime";

import { type LocalizedRenderOptions, renderLocalized } from "./render";

const presentationRuntimes = new Set<RouteRuntime>();

export function renderRouteScreen(ui: ReactElement, options: LocalizedRenderOptions = {}) {
  const apiBaseUrl = "http://localhost:3001";
  const runtime = new RouteRuntime(createAuthApi(apiBaseUrl));
  presentationRuntimes.add(runtime);
  return renderLocalized(ui, {
    ...options,
    routeContext: { apiBaseUrl, sandboxEnabled: true, runtime, navigation: new RouteNavigation() },
  });
}

afterEach(() => {
  for (const runtime of presentationRuntimes) runtime.dispose();
  presentationRuntimes.clear();
});
