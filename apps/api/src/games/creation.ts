import { randomUUID } from "node:crypto";

import { createGame } from "@neurochess/chess";
import {
  type AiGameConfiguration,
  aiGameConfigurationSchema,
  type CreatedAiGame,
  type GameSnapshot,
  initialSnapshotSchema,
} from "@neurochess/contracts";
import type { RunGameTransaction } from "@neurochess/database";

import type { Principal } from "../identity/principal.js";
import { lockPrincipal, requireActivePrincipal } from "../identity/validity.js";

import { participantsFor } from "./configuration.js";
import { GameConflictError, GameIntegrityError, GameRequestError } from "./errors.js";
import { restoreAuthorizedGame } from "./restoration.js";
import { positionOf } from "./snapshot.js";
import type { GameCreationTransaction } from "./transactions.js";

export function createGameFactory(
  repository: { write: RunGameTransaction<GameCreationTransaction> },
  options: { readonly sandboxEnabled: boolean; readonly controllerLeaseMs: number },
) {
  const { sandboxEnabled, controllerLeaseMs } = options;

  function createOwnedGame(principal: Principal, configuration: AiGameConfiguration | null) {
    return repository.write(async (tx) => {
      if (configuration === null && (!sandboxEnabled || principal.kind !== "guest")) {
        throw new GameRequestError("NOT_FOUND");
      }
      if (!(await lockPrincipal(tx, principal))) {
        throw new GameRequestError("UNAUTHORIZED");
      }
      const occupied =
        principal.kind === "account"
          ? await tx.findUnfinishedAccountGame(principal.userId)
          : await tx.findUnfinishedGame(
              principal.guestSessionId,
              configuration === null ? "sandbox" : "ordinary",
            );
      if (occupied) {
        const locked = await tx.lockGame(occupied.id);
        await requireActivePrincipal(tx, principal);
        if (!locked) throw new GameIntegrityError();
        throw new GameConflictError(
          (await restoreAuthorizedGame(tx, principal, locked, sandboxEnabled)).snapshot,
        );
      }
      const started = createGame().start();
      if (!started.ok) throw new GameIntegrityError();
      const initial = initialSnapshotSchema.safeParse({
        ...started.value,
        gameId: randomUUID(),
        version: 0,
      });
      if (!initial.success) throw new GameIntegrityError();
      const snapshot = initial.data;
      await tx.insertGame(
        {
          id: snapshot.gameId,
          ownerGuestSessionId: principal.kind === "guest" ? principal.guestSessionId : null,
          ownerUserId: principal.kind === "account" ? principal.userId : null,
          ...(configuration ? { mode: configuration.mode } : { isSandbox: true, mode: null }),
          ...positionOf(snapshot),
        },
        participantsFor(snapshot.gameId, principal, configuration),
      );
      if (configuration) await tx.setAiController(snapshot.gameId, null, controllerLeaseMs);
      await requireActivePrincipal(tx, principal);
      return snapshot;
    });
  }

  return {
    async createSandbox(principal: Principal): Promise<GameSnapshot> {
      return createOwnedGame(principal, null);
    },
    async createAi(principal: Principal, input: unknown): Promise<CreatedAiGame> {
      const configuration = aiGameConfigurationSchema.safeParse(input);
      if (!configuration.success) throw new GameRequestError("INVALID_REQUEST");
      const snapshot = await createOwnedGame(principal, configuration.data);
      return { snapshot, configuration: configuration.data };
    },
  };
}
