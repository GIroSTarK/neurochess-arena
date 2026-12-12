import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { createGameService } from "./service.js";

describe("scoped terminal history deletion", () => {
  it.each(["deleteGame", "clearHistory"] as const)(
    "%s returns a rejected promise for malformed service input",
    async (method) => {
      const repository = {
        read: vi.fn(),
        write: vi.fn(),
        expiredAiControllers: vi.fn(),
        cleanupSharedRooms: vi.fn(),
      };
      const service = createGameService(repository, { nodeEnv: "test", sandboxEnabled: true });
      const owner = { kind: "account" as const, userId: randomUUID(), sessionId: randomUUID() };
      await expect(service[method](owner, { confirm: false })).rejects.toMatchObject({
        code: "INVALID_REQUEST",
      });
      expect(repository.read).not.toHaveBeenCalled();
      expect(repository.write).not.toHaveBeenCalled();
      expect(repository.cleanupSharedRooms).not.toHaveBeenCalled();
    },
  );
});
