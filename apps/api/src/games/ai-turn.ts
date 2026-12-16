import { performance } from "node:perf_hooks";

import {
  aiControlledTurnCommandSchema,
  type GameSnapshot,
  type NormalizedMoveResponse,
} from "@neurochess/contracts";
import type { GameRepository, GameTransaction } from "@neurochess/database";

import {
  credentialFailure,
  pinTurnCredential,
  type ProviderCredentialAccess,
  type ProviderOperationAccess,
} from "../credentials/provider-access.js";
import type { Principal } from "../identity/principal.js";
import type { Operations } from "../monitoring/operations.js";
import { pinPricing } from "../pricing/calculator.js";
import { pricingColumns } from "../pricing/persistence.js";
import { AI_MOVE_INSTRUCTIONS } from "../providers/adapter.js";
import { discoverModels, effectiveParameters } from "../providers/discovery.js";
import { invokeMove } from "../providers/invoke-move.js";
import { ProviderRequestTimer } from "../providers/transport.js";

import { type AiAttemptState, commitAiAttempt } from "./ai-turn-outcome.js";
import { recoverAiExecution } from "./ai-turn-recovery.js";
import {
  type AiAdapters,
  type LockAiCommand,
  recheckAiExecution,
  reserveAiExecution,
  restoreAiExecution,
} from "./ai-turn-reservation.js";
import { persistCommand } from "./command-persistence.js";
import { requireAiWriteAuthority } from "./controller-presence.js";
import { AiTurnError, GameIntegrityError, GameRequestError } from "./errors.js";
export { AiTurnError } from "./errors.js";

export type { AiAdapters } from "./ai-turn-reservation.js";

export function createAiTurnExecutor(options: {
  readonly operations?: Operations;
  readonly repository: Pick<GameRepository, "write">;
  readonly adapters: AiAdapters;
  readonly useCredential: ProviderCredentialAccess;
  readonly lockCommand: LockAiCommand;
}) {
  const { repository, lockCommand } = options;
  const adapters = { ...options.adapters };

  return async (
    principal: Principal,
    input: unknown,
    access: ProviderOperationAccess,
  ): Promise<GameSnapshot> => {
    const turnStarted = performance.now();
    const parsed = aiControlledTurnCommandSchema.safeParse(input);
    if (!parsed.success) throw new GameRequestError("INVALID_REQUEST");
    const command = {
      ...parsed.data,
      gameId: parsed.data.gameId.toLowerCase(),
      commandId: parsed.data.commandId.toLowerCase(),
      controllerId: parsed.data.controllerId.toLowerCase(),
    };
    const writePreparation = <T>(write: (tx: GameTransaction) => Promise<T>) =>
      repository.write(async (tx) => {
        const result = await write(tx);
        await requireAiWriteAuthority(tx, principal, command);
        return result;
      });
    const { reserved, credential } = await writePreparation(async (tx) => {
      const reserved = await reserveAiExecution(tx, principal, command, {
        lockCommand,
        adapters,
        signal: access.signal,
      });
      const credential = await pinTurnCredential(
        tx,
        principal,
        reserved.selected.seat.provider,
        access,
      );
      return { reserved, credential };
    });
    const recheck = (tx: GameTransaction) =>
      recheckAiExecution(tx, principal, command, reserved, lockCommand);
    const authorization = {
      lock: recheck,
      checkValidity: (tx: GameTransaction) => requireAiWriteAuthority(tx, principal, command),
    };

    let attemptState: AiAttemptState = { kind: "none" };
    try {
      // Discovery shares the reservation fence with inference, but never holds database locks.
      const discoveryStarted = performance.now();
      const catalog = new ProviderRequestTimer();
      const discovery =
        (await options.useCredential(
          principal,
          reserved.selected.seat.provider,
          credential,
          authorization,
          (resolved) =>
            discoverModels(
              reserved.adapter,
              { ...resolved, requestTimer: catalog },
              options.operations,
            ),
        )) ?? credentialFailure;
      let catalogMs = catalog.durationMs();
      const discoveryDurationMs = Math.max(0, Math.round(performance.now() - discoveryStarted));
      const model = discovery.ok
        ? discovery.models.find((entry) => entry.id === reserved.selected.seat.modelId)
        : undefined;
      const parameters = model
        ? (reserved.adapter.resolveParameters ?? effectiveParameters)(
            reserved.selected.seat.parameters,
            model.capabilities,
          )
        : {};
      if (parameters === null) {
        await writePreparation(async (tx) => {
          const { stored, executionGame } = await restoreAiExecution(
            tx,
            await recheck(tx),
            command.step,
          );
          const paused = executionGame.pause();
          if (!paused.ok) throw new GameIntegrityError();
          await persistCommand(
            tx,
            stored,
            command.commandId,
            "pause",
            paused.value,
            "invalid_parameters",
          );
        });
        throw new AiTurnError("AI_PARAMETERS_INVALID");
      }
      const invocation = {
        ...reserved.invocation,
        effectiveParameters: parameters,
        ...pricingColumns(pinPricing(reserved.invocation.provider, reserved.invocation.modelId)),
      };
      attemptState = {
        kind: "inFlight",
        attempt: await writePreparation(async (tx) => {
          await recheck(tx);
          return tx.beginModelInvocation(invocation);
        }),
      };
      const preparationError = !discovery.ok
        ? discovery.error
        : !model || model.capabilities.moveGeneration === "unsupported"
          ? ({ code: "provider_unavailable", reason: "unsupported_model" } as const)
          : null;
      for (;;) {
        const inference = new ProviderRequestTimer();
        const response: NormalizedMoveResponse = preparationError
          ? {
              ok: false,
              error: preparationError,
              durationMs: discoveryDurationMs,
              usage: null,
              providerRequestId: null,
            }
          : ((await options.useCredential(
              principal,
              reserved.selected.seat.provider,
              credential,
              authorization,
              (resolved) =>
                invokeMove(
                  reserved.adapter,
                  {
                    ...resolved,
                    requestTimer: inference,
                    instructions: AI_MOVE_INSTRUCTIONS,
                    modelId: reserved.selected.seat.modelId,
                    parameters: { ...invocation.effectiveParameters },
                    ...(model ? { capabilities: structuredClone(model.capabilities) } : {}),
                    context: { ...reserved.context, legalMoves: [...reserved.context.legalMoves] },
                  },
                  options.operations,
                ),
            )) ?? { ...credentialFailure, durationMs: 0, usage: null, providerRequestId: null });
        attemptState = {
          kind: "received",
          attempt: attemptState.attempt,
          response,
          timing: {
            catalogMs,
            inferenceMs: inference.durationMs(),
            turnElapsedMs: Math.max(0, Math.round(performance.now() - turnStarted)),
          },
        };
        catalogMs = null;
        const received = attemptState;
        const outcome = await repository.write(async (tx) => {
          const execution = await restoreAiExecution(tx, await recheck(tx), command.step);
          const result = await commitAiAttempt(tx, {
            execution,
            command,
            reserved,
            received,
            signal: access.signal,
            operations: options.operations,
          });
          await requireAiWriteAuthority(
            tx,
            principal,
            result.kind !== "retry" && result.snapshot.state === "completed"
              ? { terminalExpiry: execution.leaseExpiry }
              : command,
          );
          return result;
        });
        if (outcome.kind !== "retry") return outcome.snapshot;
        // The committed response cannot finalize an attempt prepared for the next dispatch.
        attemptState = { kind: "none" };
        const next = await writePreparation(async (tx) => {
          const checked = await recheck(tx);
          if (access.signal.aborted) {
            const { stored, executionGame } = await restoreAiExecution(tx, checked, command.step);
            const paused = executionGame.pause();
            if (!paused.ok) throw new GameIntegrityError();
            return {
              kind: "pause" as const,
              snapshot: await persistCommand(
                tx,
                stored,
                command.commandId,
                "pause",
                paused.value,
                "execution_interrupted",
              ),
            };
          }
          return { kind: "retry" as const, attempt: await tx.beginModelInvocation(invocation) };
        });
        if (next.kind === "pause") return next.snapshot;
        attemptState = { kind: "inFlight", attempt: next.attempt };
      }
    } catch (error: unknown) {
      try {
        await repository.write((tx) =>
          recoverAiExecution(
            tx,
            principal,
            command.gameId,
            reserved.reservationId,
            attemptState,
            error,
          ),
        );
      } catch {
        // A surviving reservation remains blocked from redispatch until explicit recovery.
      }
      throw error;
    }
  };
}
