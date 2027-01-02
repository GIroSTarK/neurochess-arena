import { describe, expect, it } from "vitest";

import {
  aiControlledTurnCommandSchema,
  aiControllerRequestSchema,
  aiTurnRequestSchema,
  gameCommandIdentitySchema,
  modelDiscoveryRequestSchema,
} from "./index.js";

const durableCommand = {
  gameId: "4096aa18-cec3-4fb5-bbb0-fb8ac82970ff",
  commandId: "978ecc09-1ae0-4d7b-b3f5-b0a35a3ad6da",
  expectedVersion: 0,
};
const command = { ...durableCommand, controllerId: "4096aa18-cec3-4fb5-bbb0-fb8ac82970ff" };
const credentialId = "4096AA18-CEC3-4FB5-BBB0-FB8AC82970FF";

const credentialGeneration = "AC9FF192-68D2-41D2-A299-753967F44CB2";
const reference = { credentialId, credentialGeneration };

describe("exclusive HTTP credential contracts", () => {
  it("accepts a saved reference or session key, never both or neither", () => {
    for (const [schema, base] of [
      [modelDiscoveryRequestSchema, { provider: "openai" }],
      [aiTurnRequestSchema, command],
    ] as const) {
      expect(schema.parse({ ...base, ...reference })).toEqual({
        ...base,
        credentialId: credentialId.toLowerCase(),
        credentialGeneration: credentialGeneration.toLowerCase(),
      });
      const sessionRequest = { ...base, apiKey: "fixture" };
      expect(schema.parse(sessionRequest)).toEqual(sessionRequest);

      for (const source of [
        {},
        { credentialId },
        { credentialGeneration },
        { credentialId, credentialGeneration: "invalid" },
        { ...reference, apiKey: "fixture" },
        { ...reference, apiKey: "" },
        { credentialId: "invalid", credentialGeneration },
        { credentialId: null, credentialGeneration },
        { ...reference, userId: command.gameId },
        { ...reference, save: true },
      ]) {
        expect(schema.safeParse({ ...base, ...source }).success).toBe(false);
      }
    }
  });
  it("validates controller actions without accepting credentials or client-defined expiry", () => {
    const acquire = {
      gameId: command.gameId,
      controllerId: command.controllerId,
      expectedVersion: 0,
      action: "acquire",
    };
    expect(aiControllerRequestSchema.parse(acquire)).toEqual(acquire);
    const heartbeat = {
      action: "heartbeat",
      gameId: command.gameId,
      controllerId: command.controllerId,
      knownVersion: 0,
    };
    expect(aiControllerRequestSchema.parse(heartbeat)).toEqual(heartbeat);

    for (const knownVersion of [undefined, null, "0", -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(aiControllerRequestSchema.safeParse({ ...heartbeat, knownVersion }).success).toBe(
        false,
      );
    }

    expect(aiControllerRequestSchema.safeParse({ ...heartbeat, expectedVersion: 0 }).success).toBe(
      false,
    );

    for (const extra of [{ apiKey: "sentinel" }, { expiresAt: "2099-01-01" }, { takeover: true }]) {
      expect(aiControllerRequestSchema.safeParse({ ...acquire, ...extra }).success).toBe(false);
    }

    expect(
      aiTurnRequestSchema.safeParse({ ...command, controllerId: undefined, apiKey: "sentinel" })
        .success,
    ).toBe(false);
    expect(
      aiTurnRequestSchema.safeParse({ ...command, step: "true", apiKey: "sentinel" }).success,
    ).toBe(false);
  });
  it("keeps credentials outside both durable and controlled commands", () => {
    for (const [schema, base] of [
      [gameCommandIdentitySchema, durableCommand],
      [aiControlledTurnCommandSchema, command],
    ] as const) {
      expect(schema.parse(base)).toEqual(base);

      for (const source of [reference, { credentialGeneration }, { apiKey: "key-sentinel" }]) {
        expect(schema.safeParse({ ...base, ...source }).success).toBe(false);
      }
    }
  });
  it.each([
    { name: "empty string", apiKey: "" },
    { name: "whitespace", apiKey: " " },
    { name: "embedded newline", apiKey: "line\nbreak" },
    { name: "trailing newline", apiKey: "key\n" },
    { name: "NUL character", apiKey: "nul\0key" },
    { name: "oversized key", apiKey: "a".repeat(4097) },
  ])("rejects malformed key: $name", ({ apiKey }) => {
    expect(modelDiscoveryRequestSchema.safeParse({ provider: "openai", apiKey }).success).toBe(
      false,
    );
    expect(aiTurnRequestSchema.safeParse({ ...command, apiKey }).success).toBe(false);
  });
  it.each(["prompt", "fen", "legalMoves", "provider", "parameters", "credentialId"])(
    "rejects client-controlled %s in a turn",
    (field) => {
      expect(
        aiTurnRequestSchema.safeParse({ ...command, apiKey: "key-sentinel", [field]: "injected" })
          .success,
      ).toBe(false);
    },
  );
});
