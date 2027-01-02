import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter, once } from "node:events";

import type { FastifyInstance } from "fastify";
import { z } from "zod";

const game = z.strictObject({ gameId: z.uuid() });
const release = game.extend({ retry: z.literal([1, 2]) });

export function retryControls() {
  // The test client has its own IP from accountHarness. Keep game IDs out of provider inputs.
  const turn = new AsyncLocalStorage<string>();
  const gates = new EventEmitter();

  return {
    installRetryControls: (app: FastifyInstance) => {
      app.addHook("preHandler", (request, _reply, done) => {
        if (request.routeOptions.url !== "/games/:gameId/ai-turn") {
          done();

          return;
        }

        const { gameId } = game.parse(request.params);
        turn.run(`${request.ip}/${gameId}`, done);
      });
      app.post("/__test__/release-retry", async (request, reply) => {
        const parsed = release.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send();
        const { gameId, retry } = parsed.data;
        const released = gates.emit(`${request.ip}/${gameId}/${retry}`);

        return reply.code(released ? 204 : 409).send();
      });
    },
    waitForRetry: async (retry: number, signal: AbortSignal) => {
      const scope = turn.getStore();
      if (!scope) throw new Error("Missing browser fixture turn");
      await once(gates, `${scope}/${retry}`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      });
    },
  };
}
