import {
  type GameInvocations,
  gameInvocationsSchema,
  type GameSnapshot,
  invocationRevisionSchema,
  type PauseReason,
} from "@neurochess/contracts";
import type { RunGameTransaction, StoredModelInvocation } from "@neurochess/database";

import type { Principal } from "../identity/principal.js";
import { requireActivePrincipal } from "../identity/validity.js";
import { readBilling, readCost } from "../pricing/persistence.js";

import { requirePauseReason } from "./command-persistence.js";
import { GameIntegrityError, GameRequestError } from "./errors.js";
import { type AuthorizedGame, readAuthorizedGame, restorePosition } from "./restoration.js";
import type {
  InvocationQueryReader,
  InvocationReader,
  InvocationRecordsReader,
  InvocationReportReader,
} from "./transactions.js";

export function createInvocationReader(
  repository: { read: RunGameTransaction<InvocationQueryReader> },
  sandboxEnabled: boolean,
) {
  function read<T>(
    principal: Principal,
    gameId: string,
    project: (
      reader: InvocationReader,
      authorized: AuthorizedGame,
      pauseReason: PauseReason | null,
    ) => Promise<T>,
  ) {
    return repository.read(async (reader) => {
      await requireActivePrincipal(reader, principal);
      const stored = await reader.getGame(gameId);
      if (!stored) throw new GameRequestError("NOT_FOUND");
      const authorized = await readAuthorizedGame(reader, principal, stored, sandboxEnabled);
      if (stored.mode === "human_vs_human") throw new GameRequestError("FORBIDDEN");
      const pauseReason =
        stored.state === "paused" ? await requirePauseReason(reader, stored) : null;
      return project(reader, authorized, pauseReason);
    });
  }

  async function full(
    reader: InvocationReportReader,
    authorized: AuthorizedGame,
    pauseReason: PauseReason | null,
  ): Promise<GameInvocations> {
    const { snapshot } = await restorePosition(reader, authorized);
    return readInvocations(reader, snapshot, pauseReason);
  }

  return {
    invocations: (principal: Principal, gameId: string) => read(principal, gameId, full),
    pollInvocations(principal: Principal, gameId: string, knownRevision?: string) {
      return read(principal, gameId, async (reader, authorized, pauseReason) => {
        const { id, version } = authorized.stored;
        const revision = invocationRevisionSchema.parse(
          await reader.getInvocationRevision(id, version),
        );
        const report =
          revision === knownRevision
            ? {
                gameId: id,
                version,
                unchanged: true as const,
                pauseReason,
              }
            : await full(reader, authorized, pauseReason);
        return { revision, report };
      });
    },
  };
}

async function readInvocations(
  reader: InvocationRecordsReader,
  snapshot: GameSnapshot,
  pauseReason: PauseReason | null,
): Promise<GameInvocations> {
  const turns = await reader.getAiTurns(snapshot.gameId);
  const attempts = await reader.getModelInvocations(snapshot.gameId);
  const byTurn = new Map<string, StoredModelInvocation[]>();
  for (const attempt of attempts) {
    const group = byTurn.get(attempt.turnId) ?? [];
    group.push(attempt);
    byTurn.set(attempt.turnId, group);
  }
  const result = gameInvocationsSchema.safeParse({
    gameId: snapshot.gameId,
    version: snapshot.version,
    pauseReason,
    turns: turns.map((turn) => {
      const invocations = byTurn.get(turn.id) ?? [];
      if (invocations.length !== turn.attemptCount || turn.ply > snapshot.moves.length + 1) {
        throw new GameIntegrityError();
      }
      return {
        id: turn.id,
        ply: turn.ply,
        color: turn.color,
        invalidOutputCount: turn.invalidOutputCount,
        acceptedMovePly: turn.acceptedMovePly,
        attempts: invocations.map((attempt) => ({
          id: attempt.id,
          attemptNumber: attempt.attemptNumber,
          commandId: attempt.commandId,
          expectedVersion: attempt.expectedVersion,
          provider: attempt.provider,
          modelId: attempt.modelId,
          effectiveParameters: attempt.effectiveParameters,
          outcome: attempt.outcome,
          error:
            attempt.errorCode === null
              ? null
              : {
                  code: attempt.errorCode,
                  ...(attempt.errorReason === null ? {} : { reason: attempt.errorReason }),
                },
          durationMs: attempt.durationMs,
          timing:
            attempt.turnElapsedMs === null
              ? null
              : {
                  catalogMs: attempt.catalogMs,
                  inferenceMs: attempt.inferenceMs,
                  turnElapsedMs: attempt.turnElapsedMs,
                },
          usage: attempt.usageReported
            ? {
                inputTokens: attempt.inputTokens,
                outputTokens: attempt.outputTokens,
                totalTokens: attempt.totalTokens,
              }
            : null,
          commentary: attempt.commentary,
          billing: readBilling(attempt.billingUsage),
          cost: readCost(attempt),
        })),
      };
    }),
  });
  if (!result.success) throw new GameIntegrityError();
  return result.data;
}
