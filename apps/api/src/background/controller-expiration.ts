import type { GameService } from "../games/service.js";

import { createPeriodicTask } from "./lifecycle.js";

export function createControllerExpiration(
  games: Pick<GameService, "expireControllers">,
  log: { error(message: string): void },
) {
  return createPeriodicTask({
    intervalMs: 2_000,
    run: () => games.expireControllers(),
    onFailure: () => log.error("Controller presence cleanup failed"),
  });
}
