import { describe, expect, it, vi } from "vitest";

import {
  failures,
  initialGame,
  pausedGame,
  quotaFailure,
  quotaTelemetry,
} from "../../../../test/api-responses";
import { jsonResponse } from "../test/fixtures";

import { createAiApi } from "./ai-client";

const origin = "https://api.example.test";
const gameId = initialGame.gameId;
const controllerId = "55555555-5555-4555-8555-555555555555";
const signal = new AbortController().signal;

describe("current API responses in the browser", () => {
  it("requests precise timing and rejects impossible or unexpected measurements", async () => {
    const turn = quotaTelemetry.turns[0]!;
    const read = (timing: unknown) => {
      const payload = {
        ...quotaTelemetry,
        turns: [{ ...turn, attempts: [{ ...turn.attempts[0], timing }] }],
      };
      return createAiApi(origin, {
        fetch: async (_, init) =>
          new Headers(init?.headers)
            .get("accept")
            ?.includes("application/vnd.neurochess.invocations.v2+json")
            ? Response.json(payload)
            : Response.json(quotaTelemetry),
      }).invocations(gameId, signal);
    };
    const timing = { catalogMs: 3, inferenceMs: 0, turnElapsedMs: 12 };
    expect((await read(timing)).turns[0]?.attempts[0]).toMatchObject({ timing });
    for (const invalid of [
      { ...timing, inferenceMs: -1 },
      { ...timing, catalogMs: 13 },
      { ...timing, turnElapsedMs: null },
      { ...timing, privateData: "canary" },
    ]) {
      await expect(read(invalid)).rejects.toMatchObject({ kind: "malformed" });
    }
  });

  it("validates pause metadata separately from the v1 JSON shape", async () => {
    const read = (reason: string) =>
      createAiApi(origin, {
        fetch: async () =>
          Response.json(quotaTelemetry, {
            headers: { "X-Neurochess-Pause-Reason": reason },
          }),
      }).invocations(gameId, signal);
    await expect(read("invalid_parameters")).resolves.toEqual({
      ...quotaTelemetry,
      pauseReason: "invalid_parameters",
    });
    await expect(read("private-canary")).rejects.toMatchObject({ kind: "malformed" });
  });
  it("separates transport failure, application throttling and provider quota without retrying", async () => {
    const discover = async (fetch: typeof globalThis.fetch) =>
      createAiApi(origin, { fetch }).discover({ provider: "openai", apiKey: "fixture" }, signal);
    const transport = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline"));
    await expect(discover(transport)).rejects.toMatchObject({ kind: "network" });
    expect(transport).toHaveBeenCalledOnce();

    const limited = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(failures.limited, {
        status: 429,
        headers: { "Retry-After": "17" },
      }),
    );
    await expect(discover(limited)).rejects.toMatchObject({
      kind: "rate_limited",
      status: 429,
      code: "RATE_LIMITED",
      requestId: "req-1",
      retryAfterSeconds: 17,
    });
    expect(limited).toHaveBeenCalledOnce();
    const quota = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(quotaFailure));
    await expect(discover(quota)).resolves.toEqual(quotaFailure);
    expect(quota).toHaveBeenCalledOnce();
  });

  it("reads a 200 provider pause and its attempt without resubmitting the turn", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(jsonResponse(pausedGame))
      .mockResolvedValueOnce(jsonResponse(quotaTelemetry));
    const api = createAiApi(origin, { fetch });
    const command = {
      gameId,
      commandId: quotaTelemetry.turns[0]!.attempts[0]!.commandId,
      controllerId,
      expectedVersion: 0,
    };
    await expect(api.turn(command, { apiKey: "fixture" }, signal)).resolves.toEqual(pausedGame);
    await expect(api.invocations(gameId, signal)).resolves.toEqual(quotaTelemetry);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      409,
      failures.conflict,
      {
        kind: "api",
        status: 409,
        code: "GAME_CONFLICT",
        requestId: "req-1",
        currentSnapshot: pausedGame,
      },
    ],
    [
      409,
      failures.controller,
      {
        kind: "api",
        status: 409,
        name: "AiRequestFailure",
        code: "AI_CONTROLLER_LOST",
        requestId: "req-1",
      },
    ],
    [
      409,
      { ...failures.missing, code: "INVALID_GAME_STATE" },
      { kind: "api", code: "INVALID_GAME_STATE", currentSnapshot: undefined },
    ],
    [
      422,
      { code: "AI_PARAMETERS_INVALID", requestId: "req-2" },
      { kind: "api", status: 422, code: "AI_PARAMETERS_INVALID", requestId: "req-2" },
    ],
    [409, { code: "AI_PARAMETERS_INVALID", requestId: "req-2" }, { kind: "malformed" }],
    [422, failures.conflict, { kind: "malformed" }],
    [409, failures.missing, { kind: "malformed" }],
    [404, failures.missing, { kind: "api", code: "NOT_FOUND", currentSnapshot: undefined }],
    [404, { ...failures.missing, currentSnapshot: pausedGame }, { kind: "malformed" }],
    [409, { ...failures.conflict, currentSnapshot: undefined }, { kind: "malformed" }],
  ] as const)(
    "checks the authorized snapshot boundary on HTTP %i (case %#)",
    async (status, example, expected) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(jsonResponse(example, status));
      const api = createAiApi(origin, { fetch });
      await expect(
        api.turn(
          {
            gameId,
            controllerId,
            commandId: "44444444-4444-4444-8444-444444444444",
            expectedVersion: 0,
          },
          { apiKey: "fixture" },
          signal,
        ),
      ).rejects.toMatchObject(expected);
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  it("rejects even a valid conflict body on a read that cannot return a snapshot conflict", async () => {
    const api = createAiApi(origin, { fetch: async () => jsonResponse(failures.conflict, 409) });
    await expect(api.details(gameId, signal)).rejects.toMatchObject({
      kind: "malformed",
      currentSnapshot: undefined,
    });
  });
});
