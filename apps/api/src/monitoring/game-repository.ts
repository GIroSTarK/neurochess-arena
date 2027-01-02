import { performance } from "node:perf_hooks";

import type { GameRepository, GameTransaction } from "@neurochess/database";

import { observe, type Operations } from "./operations.js";

export function monitorGameRepository(
  repository: GameRepository,
  operations: Operations,
): GameRepository {
  async function acquire<T>(lock: () => Promise<T>) {
    const start = performance.now();
    const result = await lock();
    observe(operations, (sink) => sink.duration("databaseLock", performance.now() - start));

    return result;
  }

  // Keep the observer scoped to the same API instance as the transaction and its replay.
  function monitored(tx: GameTransaction) {
    return {
      ...tx,
      operations,
      lockGuest: (id: string) => acquire(() => tx.lockGuest(id)),
      lockAccount: (id: string) => acquire(() => tx.lockAccount(id)),
      lockGame: (id: string) => acquire(() => tx.lockGame(id)),
      lockSharedRooms: () => acquire(() => tx.lockSharedRooms()),
    };
  }

  return {
    ...repository,
    read: (action) =>
      repository.read((reader) => {
        const scoped = { ...reader, operations };

        return action(scoped);
      }),
    write: (action) => repository.write((tx) => action(monitored(tx))),
  };
}
