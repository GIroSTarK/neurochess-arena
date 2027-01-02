import { type AiMoveOutput, aiMoveOutputSchema, type ProviderFailure } from "@neurochess/contracts";

const MAX_VISIBLE_TEXT_LENGTH = 64_000;

export function parseMoveOutput(
  parts: readonly string[],
  apiKey: string,
): { ok: true; output: AiMoveOutput } | { ok: false; error: ProviderFailure } {
  // Apply this limit only after the adapter has classified the finish reason.
  const length = parts.reduce((total, part) => total + part.length, 0);

  if (length > MAX_VISIBLE_TEXT_LENGTH) {
    return { ok: false, error: { code: "provider_unavailable", reason: "invalid_response" } };
  }

  const output = parseMoveJson(parts.join(""));

  return output === null
    ? { ok: false, error: { code: "model_invalid", reason: "malformed_output" } }
    : { ok: true, output: sanitizeMoveOutput(output, apiKey) };
}

function parseMoveJson(text: string): AiMoveOutput | null {
  let value: unknown;

  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return null;
  }

  const output = aiMoveOutputSchema.safeParse(value);

  return output.success ? output.data : null;
}

export function sanitizeMoveOutput(output: AiMoveOutput, apiKey: string): AiMoveOutput {
  const commentary = output.commentary;

  if (
    commentary !== undefined &&
    (commentary.includes("\0") || (apiKey.length > 0 && commentary.includes(apiKey)))
  ) {
    // Optional viewer text must not persist a credential echo or a PostgreSQL-incompatible NUL.
    return { move: output.move };
  }

  return output;
}
