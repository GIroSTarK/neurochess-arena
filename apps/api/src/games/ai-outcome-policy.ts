import type { MeasuredMoveResponse } from "../providers/invoke-move.js";

export const MAX_INVALID_OUTPUTS_PER_TURN = 3;

export type ClassifiedAiResponse =
  | { readonly kind: "legal"; readonly response: Extract<MeasuredMoveResponse, { ok: true }> }
  | { readonly kind: "invalid"; readonly response: Extract<MeasuredMoveResponse, { ok: false }> }
  | {
      readonly kind: "providerFailure";
      readonly response: Extract<MeasuredMoveResponse, { ok: false }>;
    };

export type AiOutcome =
  | { readonly kind: "retry" }
  | { readonly kind: "move"; readonly move: string }
  | { readonly kind: "pause" }
  | { readonly kind: "technicalLoss" };

export function decideAiOutcome(
  classified: ClassifiedAiResponse,
  invalidOutputCount: number,
  retryCancelled: boolean,
): AiOutcome {
  // Legal-response cancellation is classified before its invocation is written.
  if (classified.kind === "legal") return { kind: "move", move: classified.response.output.move };
  if (classified.kind === "providerFailure") return { kind: "pause" };

  // The count includes this response; cancellation cannot erase an observed invalid output.
  if (invalidOutputCount >= MAX_INVALID_OUTPUTS_PER_TURN) return { kind: "technicalLoss" };

  return retryCancelled ? { kind: "pause" } : { kind: "retry" };
}
