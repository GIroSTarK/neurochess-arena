import type { GameService } from "../games/service.js";

import { createPeriodicTask } from "./lifecycle.js";

export function createRoomCleanup(
  games: Pick<GameService, "cleanupSharedRooms">,
  log: { error(message: string): void },
) {
  return createPeriodicTask({
    intervalMs: 30_000,
    run: () => games.cleanupSharedRooms(),
    onFailure: () => log.error("Shared room cleanup failed"),
  });
}
