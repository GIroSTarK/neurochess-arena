import { performance } from "node:perf_hooks";

import {
  type AiControlledTurnCommand,
  aiControlledTurnCommandSchema,
  type GameSnapshot,
  type NormalizedMoveResponse,
  type ProviderFailure,
} from "@neurochess/contracts";
import type { RunGameTransaction } from "@neurochess/database";

import {
  credentialFailure,
  pinTurnCredential,
  type ProviderCredentialAccess,
  type ProviderOperationAccess,
} from "../credentials/provider-access.js";
import type { Principal } from "../identity/principal.js";
import { observe, type Operations } from "../monitoring/operations.js";
import { pinPricing } from "../pricing/calculator.js";
import { pricingColumns } from "../pricing/persistence.js";
import { AI_MOVE_INSTRUCTIONS, type ProviderRequestAccess } from "../providers/adapter.js";
import { discoverModels, effectiveParameters } from "../providers/discovery.js";
import { invokeMove } from "../providers/invoke-move.js";
import { ProviderRequestTimer } from "../providers/transport.js";

import { type AiAttemptState, commitAiAttempt, type ReceivedAiAttempt } from "./ai-turn-outcome.js";
import { recoverAiExecution } from "./ai-turn-recovery.js";
import {
  type AiAdapters,
  recheckAiExecution,
  reserveAiExecution,
  restoreAiExecution,
} from "./ai-turn-reservation.js";
import { persistCommand } from "./command-persistence.js";
import { requireAiWriteAuthority } from "./controller-presence.js";
import { AiTurnError, GameIntegrityError, GameRequestError } from "./errors.js";
import type {
  AiDispatchTransaction,
  AiExecutionRecheckTransaction,
  AiTurnTransaction,
  AiWriteAuthority,
} from "./transactions.js";
export { AiTurnError } from "./errors.js";

export type { AiAdapters } from "./ai-turn-reservation.js";

function parseCommand(input: unknown): AiControlledTurnCommand {
  const parsed = aiControlledTurnCommandSchema.safeParse(input);
  if (!parsed.success) throw new GameRequestError("INVALID_REQUEST");
  return {
    ...parsed.data,
    gameId: parsed.data.gameId.toLowerCase(),
    commandId: parsed.data.commandId.toLowerCase(),
    controllerId: parsed.data.controllerId.toLowerCase(),
  };
}

function failedRequest(error: ProviderFailure, durationMs: number): NormalizedMoveResponse {
  return { ok: false, error, durationMs, usage: null, providerRequestId: null };
}

export function createAiTurnExecutor(options: {
  readonly operations?: Operations | undefined;
  readonly repository: { write: RunGameTransaction<AiTurnTransaction> };
  readonly adapters: AiAdapters;
  readonly useCredential: ProviderCredentialAccess<AiDispatchTransaction>;
  readonly sandboxEnabled: boolean;
}) {
  const { repository, sandboxEnabled, operations, useCredential } = options;
  const adapters = { ...options.adapters };

  async function reserveExecution(
    principal: Principal,
    command: AiControlledTurnCommand,
    access: ProviderOperationAccess,
  ) {
    const { signal } = access;
    const { reserved, credential } = await repository.write(async (tx) => {
      const reserved = await reserveAiExecution(tx, principal, command, {
        sandboxEnabled,
        adapters,
        signal,
      });
      const credential = await pinTurnCredential(
        tx,
        principal,
        reserved.invocation.provider,
        access,
      );
      await requireAiWriteAuthority(tx, principal, command);
      return { reserved, credential };
    });
    const recheck = (tx: AiExecutionRecheckTransaction) =>
      recheckAiExecution(tx, principal, command, reserved, sandboxEnabled);
    const authorization = {
      lock: recheck,
      checkValidity: (tx: AiWriteAuthority) => requireAiWriteAuthority(tx, principal, command),
    };
    function withCredential<T>(operation: (input: ProviderRequestAccess) => Promise<T>) {
      return useCredential(
        principal,
        reserved.invocation.provider,
        credential,
        authorization,
        operation,
      );
    }
    return { principal, command, reserved, signal, recheck, withCredential };
  }
  type Execution = Awaited<ReturnType<typeof reserveExecution>>;

  async function prepareModel({ reserved, withCredential }: Execution) {
    const started = performance.now();
    const catalog = new ProviderRequestTimer(operations);
    const {
      adapter,
      selected: { seat },
    } = reserved;
    const discovery =
      (await withCredential((resolved) =>
        discoverModels(adapter, { ...resolved, requestTimer: catalog }, operations),
      )) ?? credentialFailure;
    const catalogMs = catalog.durationMs();
    const durationMs = Math.max(0, Math.round(performance.now() - started));
    const model = discovery.ok
      ? discovery.models.find((entry) => entry.id === seat.modelId)
      : undefined;
    const parameters = model
      ? (adapter.resolveParameters ?? effectiveParameters)(seat.parameters, model.capabilities)
      : {};
    if (parameters === null) return { kind: "invalidParameters" } as const;

    const invocation = {
      ...reserved.invocation,
      effectiveParameters: parameters,
      ...pricingColumns(pinPricing(seat.provider, seat.modelId)),
    };
    if (!discovery.ok || !model || model.capabilities.moveGeneration === "unsupported") {
      const failure = failedRequest(
        discovery.ok
          ? { code: "provider_unavailable", reason: "unsupported_model" }
          : discovery.error,
        durationMs,
      );
      return { kind: "failed", invocation, catalogMs, failure } as const;
    }
    return { kind: "ready", invocation, catalogMs, capabilities: model.capabilities } as const;
  }
  type PreparedModel = Awaited<ReturnType<typeof prepareModel>>;

  function beginAttempt(
    { principal, command, signal, recheck }: Execution,
    model: PreparedModel,
    phase: "initial" | "retry",
  ) {
    return repository.write(async (tx) => {
      const checked = await recheck(tx);
      // A cancelled retry must preserve the last invalid outcome without creating a new attempt.
      if (model.kind === "invalidParameters" || (phase === "retry" && signal.aborted)) {
        const reason =
          model.kind === "invalidParameters" ? "invalid_parameters" : "execution_interrupted";
        const { stored, executionGame } = await restoreAiExecution(tx, checked);
        const paused = executionGame.pause();
        if (!paused.ok) throw new GameIntegrityError();
        const snapshot = await persistCommand(
          tx,
          stored,
          command.commandId,
          "pause",
          paused.value,
          reason,
        );
        await requireAiWriteAuthority(tx, principal, command);
        return { kind: "pause", reason, snapshot } as const;
      }
      const attempt = await tx.beginModelInvocation(model.invocation);
      await requireAiWriteAuthority(tx, principal, command);
      return {
        kind: "inFlight",
        attempt,
        model,
        catalogMs: phase === "initial" ? model.catalogMs : null,
      } as const;
    });
  }
  type InFlight = Extract<Awaited<ReturnType<typeof beginAttempt>>, { kind: "inFlight" }>;

  async function dispatchAttempt(
    { reserved, withCredential }: Execution,
    { attempt, model, catalogMs }: InFlight,
    turnStarted: number,
  ): Promise<ReceivedAiAttempt> {
    const inference = new ProviderRequestTimer(operations);
    let response: NormalizedMoveResponse;
    if (model.kind === "failed") {
      response = model.failure;
    } else {
      const request = {
        requestTimer: inference,
        instructions: AI_MOVE_INSTRUCTIONS,
        modelId: model.invocation.modelId,
        parameters: { ...model.invocation.effectiveParameters },
        capabilities: structuredClone(model.capabilities),
        context: { ...reserved.context, legalMoves: [...reserved.context.legalMoves] },
      };
      response =
        (await withCredential((resolved) =>
          invokeMove(reserved.adapter, { ...resolved, ...request }, operations),
        )) ?? failedRequest(credentialFailure.error, 0);
    }
    return {
      kind: "received",
      attempt,
      response,
      timing: {
        catalogMs,
        inferenceMs: inference.durationMs(),
        turnElapsedMs: Math.max(0, Math.round(performance.now() - turnStarted)),
      },
    };
  }

  function commitAttempt(
    { principal, command, reserved, signal, recheck }: Execution,
    received: ReceivedAiAttempt,
  ) {
    return repository.write(async (tx) => {
      const execution = await restoreAiExecution(tx, await recheck(tx));
      const result = await commitAiAttempt(tx, {
        execution,
        command,
        reserved,
        received,
        signal,
        operations,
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
  }

  async function recoverExecution(
    { principal, command, reserved }: Execution,
    state: AiAttemptState,
    error: unknown,
  ) {
    try {
      await repository.write((tx) =>
        recoverAiExecution(tx, principal, command.gameId, reserved.reservationId, state, error),
      );
    } catch {
      // A surviving reservation still prevents redispatch until explicit recovery.
    }
  }

  return async (
    principal: Principal,
    input: unknown,
    access: ProviderOperationAccess,
  ): Promise<GameSnapshot> => {
    const turnStarted = performance.now();
    const execution = await reserveExecution(principal, parseCommand(input), access);
    let state: AiAttemptState = { kind: "none" };
    try {
      const model = await prepareModel(execution);
      let next = await beginAttempt(execution, model, "initial");
      while (next.kind === "inFlight") {
        state = next;
        state = await dispatchAttempt(execution, next, turnStarted);
        const result = await commitAttempt(execution, state);
        if (result.kind !== "retry") return result.snapshot;
        state = { kind: "none" };
        next = await beginAttempt(execution, model, "retry");
      }
      if (next.reason === "execution_interrupted") return next.snapshot;
    } catch (error) {
      await recoverExecution(execution, state, error);
      throw error;
    } finally {
      observe(operations, (sink) => sink.duration("aiTurn", performance.now() - turnStarted));
    }
    // The invalid-parameter pause has committed. There is no uncertain execution to recover.
    throw new AiTurnError("AI_PARAMETERS_INVALID");
  };
}
