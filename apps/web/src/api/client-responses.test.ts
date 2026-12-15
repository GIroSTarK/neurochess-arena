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
    [409, failures.conflict, { kind: "api", code: "GAME_CONFLICT", currentSnapshot: pausedGame }],
    [409, failures.controller, { name: "AiRequestFailure", code: "AI_CONTROLLER_LOST" }],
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
        api.controller(
          {
            gameId,
            controllerId,
            action: "acquire",
            expectedVersion: 0,
          },
          signal,
        ),
      ).rejects.toMatchObject(expected);
      expect(fetch).toHaveBeenCalledOnce();
    },
  );
});
