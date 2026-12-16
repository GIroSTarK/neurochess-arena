import type {
  AiParameters,
  AiProvider,
  ChessColor,
  ModelCapabilities,
  ModelDiscoveryResult,
  NormalizedMoveResponse,
  ProviderFailure,
  UciMove,
} from "@neurochess/contracts";

import type { ProviderRequestTimer } from "./transport.js";

export interface ProviderRequestAccess {
  // Request-scoped only: adapters must not retain credentials on an instance.
  readonly apiKey: string;
  readonly signal: AbortSignal;
  readonly beforeDispatch?: () => Promise<ProviderFailure | null>;
  readonly requestTimer?: ProviderRequestTimer;
}

// A rejected local check must bypass provider error normalization and telemetry.
// A returned failure (such as a revoked credential) is still a provider outcome.
export class DispatchCheckError extends Error {}

function guardDispatch<T extends ProviderRequestAccess>(input: T): T & { apiKey: string } {
  const check = input.beforeDispatch;
  if (!check) return { ...input };
  return {
    ...input,
    async beforeDispatch() {
      try {
        return await check();
      } catch (cause) {
        throw new DispatchCheckError("Provider dispatch check failed", { cause });
      }
    },
  };
}

export async function callAdapter<T extends ProviderRequestAccess, R>(
  input: T,
  call: (request: T) => Promise<R>,
): Promise<R> {
  const request = guardDispatch(input);
  const cancelled = Promise.withResolvers<never>();
  const onAbort = () => cancelled.reject(new Error("Provider request cancelled"));
  input.signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([
      Promise.resolve().then(() => {
        if (input.signal.aborted) throw new Error("Provider request cancelled");
        return call(request);
      }),
      cancelled.promise,
    ]);
  } finally {
    request.apiKey = "";
    input.signal.removeEventListener("abort", onAbort);
  }
}

export interface AiChessContext {
  readonly fen: string;
  readonly pgn: string;
  readonly color: ChessColor;
  readonly turn: ChessColor;
  readonly legalMoves: readonly UciMove[];
}

export interface MoveRequest extends ProviderRequestAccess {
  readonly instructions: string;
  readonly modelId: string;
  readonly parameters: Readonly<AiParameters>;
  // Resolved by this request's discovery, never cached on an adapter instance.
  readonly capabilities?: ModelCapabilities;
  // Built from authoritative history; never includes identities or analysis.
  readonly context: AiChessContext;
}

export const AI_MOVE_INSTRUCTIONS =
  "Choose exactly one move from the supplied legalMoves. Return a JSON object with a required " +
  "move field containing that move in UCI notation. You may include a commentary field with " +
  "a concise explanation for viewers. Do not resign or return any other fields.";

export interface AiProviderAdapter {
  readonly provider: AiProvider;
  // Pure parameter resolution includes required wire defaults before persistence.
  readonly resolveParameters?: (
    requested: Readonly<AiParameters>,
    capabilities: ModelCapabilities,
  ) => AiParameters | null;
  listModels(input: ProviderRequestAccess): Promise<ModelDiscoveryResult>;
  requestMove(input: MoveRequest): Promise<NormalizedMoveResponse>;
}
