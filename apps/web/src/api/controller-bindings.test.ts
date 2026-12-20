import { createClient } from "@neurochess/client";
import { describe, expect, it, vi } from "vitest";

import { GAME_ID, OTHER_GAME_ID, snapshot } from "../test/fixtures";

import { createMatchApi } from "./ai-client";
import { roomGameApi } from "./room-game-client";

function setup() {
  const client = createClient({
    origin: "https://api.example.test",
    expectedIdentity: "guest",
    signal: new AbortController().signal,
    fetch: vi.fn(),
  });
  return { client, signal: new AbortController().signal };
}

describe("page controller bindings", () => {
  it("renews the lease only for the controller's current game", async () => {
    const { client, signal } = setup();
    const current = snapshot();
    const heartbeat = vi.spyOn(client.games, "heartbeat").mockResolvedValue(current);
    const command = { action: "heartbeat" as const, gameId: GAME_ID, controllerId: OTHER_GAME_ID };
    const api = createMatchApi(client);
    await expect(api.controller(command, signal, current)).resolves.toBe(current);
    expect(heartbeat).toHaveBeenCalledWith(current, command.controllerId, signal);
    await expect(
      api.controller({ ...command, gameId: OTHER_GAME_ID }, signal, current),
    ).rejects.toMatchObject({ kind: "malformed" });
    expect(heartbeat).toHaveBeenCalledOnce();
  });

  it("preserves the report reference for polling and requests a full manual refresh", async () => {
    const { client, signal } = setup();
    const report = { gameId: GAME_ID, version: 0, turns: [] };
    const read = vi.spyOn(client.games, "invocations").mockResolvedValue(report);
    const poll = vi.spyOn(client.games, "pollInvocations").mockResolvedValue(report);
    const api = createMatchApi(client);
    await expect(api.invocations(GAME_ID, signal, report)).resolves.toBe(report);
    expect(poll.mock.calls[0]?.[1]).toBe(report);
    expect(poll.mock.calls[0]?.[2]).toBe(signal);
    expect(read).not.toHaveBeenCalled();
    await api.invocations(GAME_ID, signal);
    expect(read).toHaveBeenCalledWith(GAME_ID, signal);
    expect(poll).toHaveBeenCalledOnce();
  });

  it.each(["pause", "resume"] as const)(
    "prevents the room controller from issuing %s",
    async (action) => {
      const { client, signal } = setup();
      const lifecycle = vi.spyOn(client.games, "lifecycle");
      await expect(
        roomGameApi(client).lifecycle(
          { gameId: GAME_ID, commandId: OTHER_GAME_ID, expectedVersion: 0, action },
          signal,
        ),
      ).rejects.toMatchObject({ kind: "malformed" });
      expect(lifecycle).not.toHaveBeenCalled();
    },
  );
});
