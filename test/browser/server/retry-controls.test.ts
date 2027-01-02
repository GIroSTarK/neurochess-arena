import { randomUUID } from "node:crypto";

import Fastify from "fastify";
import { expect, it } from "vitest";

import { retryControls } from "./retry-controls.js";

it("releases only the matching browser, game and retry and removes cancelled waits", async () => {
  const app = Fastify();
  const { installRetryControls, waitForRetry } = retryControls();
  const gameId = randomUUID();
  const controller = new AbortController();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  await app.register(async (routes) => {
    routes.post("/games/:gameId/ai-turn", async () => {
      const waiting = waitForRetry(1, controller.signal);
      first.resolve();
      await waiting;
      const next = waitForRetry(2, controller.signal);
      second.resolve();
      await expect(next).rejects.toMatchObject({ name: "AbortError" });

      return {};
    });
  });
  installRetryControls(app);
  const release = async (retry: number, id = gameId, remoteAddress = "127.0.0.1") =>
    (
      await app.inject({
        url: "/__test__/release-retry",
        method: "POST",
        remoteAddress,
        payload: { gameId: id, retry },
      })
    ).statusCode;

  try {
    const turn = app.inject({
      url: `/games/${gameId}/ai-turn`,
      method: "POST",
      remoteAddress: "127.0.0.1",
    });
    await first.promise;
    expect(await release(3)).toBe(400);
    expect(await release(2)).toBe(409);
    expect(await release(1, randomUUID())).toBe(409);
    expect(await release(1, gameId, "127.0.0.2")).toBe(409);
    expect(await release(1)).toBe(204);
    await second.promise;
    expect(await release(1)).toBe(409);
    controller.abort();
    expect((await turn).statusCode).toBe(200);
    expect(await release(2)).toBe(409);
  } finally {
    controller.abort();
    await app.close();
  }
});
