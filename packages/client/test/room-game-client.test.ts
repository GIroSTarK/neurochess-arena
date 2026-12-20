import { describe, expect, it, vi } from "vitest";

import {
  errorResponse,
  jsonResponse,
  requestBody,
  requestPath,
} from "../../../test/http-fixtures.js";

import {
  ACCOUNT,
  afterE4,
  GAME_ID,
  initial,
  INVITATION,
  joined,
  OTHER_GAME_ID,
  testClient,
  waitingRoom,
} from "./fixtures.js";

describe("room gameplay HTTP boundary", () => {
  it("recognizes unverified accounts only on room reads and invitation writes", async () => {
    const api = testClient({
      expectedIdentity: ACCOUNT,
      fetch: async () => errorResponse("ROOM_ACCOUNT_UNVERIFIED", 403),
    });
    const signal = new AbortController().signal;
    const command = { gameId: GAME_ID, commandId: OTHER_GAME_ID, expectedVersion: 0 };
    const denied = { kind: "api", code: "ROOM_ACCOUNT_UNVERIFIED" };
    await expect(api.rooms.read(GAME_ID, signal)).rejects.toMatchObject(denied);
    await expect(
      api.rooms.invitation({ ...command, action: "replace" }, signal),
    ).rejects.toMatchObject(denied);
    await expect(
      api.games.lifecycle({ ...command, action: "abort" }, signal),
    ).rejects.toMatchObject({
      kind: "malformed",
    });
  });

  it("uses the versioned abort command for owner closure and validates its room identity", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        ...initial,
        version: 1,
        state: "aborted",
        terminationReason: "aborted",
        legalMoves: [],
      }),
    );
    const api = testClient({ expectedIdentity: ACCOUNT, fetch: fetcher });
    const command = {
      gameId: GAME_ID,
      commandId: OTHER_GAME_ID,
      expectedVersion: 0,
      action: "abort" as const,
    };
    await api.games.lifecycle(command, new AbortController().signal);
    expect(requestPath(fetcher.mock.calls[0]![0])).toBe(`/games/${GAME_ID}/lifecycle`);
    expect(JSON.parse(requestBody(fetcher.mock.calls[0]![1]))).toEqual(command);
    fetcher.mockResolvedValue(jsonResponse({ ...initial, gameId: OTHER_GAME_ID }));
    await expect(api.games.lifecycle(command, new AbortController().signal)).rejects.toMatchObject({
      kind: "malformed",
    });
  });
  it("validates invitation commands, issued secrets and the returned room identity", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        room: { ...waitingRoom(), snapshot: { ...waitingRoom().snapshot, version: 1 } },
        invitation: INVITATION,
      }),
    );
    const api = testClient({ expectedIdentity: ACCOUNT, fetch: fetcher });
    const command = {
      gameId: GAME_ID,
      commandId: OTHER_GAME_ID,
      expectedVersion: 0,
      action: "replace" as const,
    };
    await expect(
      api.rooms.invitation(command, new AbortController().signal),
    ).resolves.toMatchObject({
      invitation: INVITATION,
    });
    expect(requestPath(fetcher.mock.calls[0]![0])).toBe(`/rooms/${GAME_ID}/invitation`);
    expect(JSON.parse(requestBody(fetcher.mock.calls[0]![1]))).toEqual(command);
    await expect(
      api.rooms.invitation({ ...command, expectedVersion: -1 }, new AbortController().signal),
    ).rejects.toMatchObject({ kind: "malformed" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    for (const issued of [
      { room: waitingRoom(), invitation: "unsafe" },
      {
        room: { ...waitingRoom(), snapshot: { ...initial, gameId: OTHER_GAME_ID } },
        invitation: INVITATION,
      },
    ]) {
      fetcher.mockResolvedValue(jsonResponse(issued));
      await expect(
        api.rooms.invitation(command, new AbortController().signal),
      ).rejects.toMatchObject({
        kind: "malformed",
      });
    }
  });
  it("sends cookie/identity-bound canonical human commands, with no provider endpoints", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ ...afterE4, version: 2 }));
    const api = testClient({ expectedIdentity: ACCOUNT, fetch: fetcher });
    const command = {
      gameId: GAME_ID,
      commandId: crypto.randomUUID(),
      expectedVersion: 1,
      move: "e2e4",
    };
    await api.games.move(command, new AbortController().signal);
    expect(requestPath(fetcher.mock.calls[0]![0])).toBe(`/games/${GAME_ID}/moves`);
    expect(JSON.parse(requestBody(fetcher.mock.calls[0]![1]))).toEqual(command);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({
      credentials: "include",
      headers: {
        "x-neurochess-identity": "account",
        "x-neurochess-expected-account": ACCOUNT,
      },
    });
  });
  it("rejects cross-game private replies and conflicts", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ ...joined, snapshot: { ...initial, gameId: OTHER_GAME_ID } }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            code: "GAME_CONFLICT",
            message: "Conflict",
            requestId: "test",
            currentSnapshot: { ...initial, gameId: OTHER_GAME_ID },
          },
          409,
        ),
      );
    const api = testClient({ fetch: fetcher });
    await expect(api.rooms.read(GAME_ID, new AbortController().signal)).rejects.toMatchObject({
      kind: "malformed",
    });
    await expect(
      api.games.move(
        { gameId: GAME_ID, commandId: crypto.randomUUID(), expectedVersion: 1, move: "e2e4" },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ kind: "malformed" });
  });
  it("clears identity on authorization loss and fences late replies after cancellation", async () => {
    const abort = new AbortController();
    const lost = vi.fn();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(errorResponse("UNAUTHORIZED", 401))
      .mockImplementationOnce(async () => {
        abort.abort();
        return jsonResponse(joined);
      });
    const api = testClient({ fetch: fetcher, signal: abort.signal, onAccessLost: lost });
    await expect(api.rooms.read(GAME_ID, new AbortController().signal)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(lost).toHaveBeenCalledOnce();
    await expect(api.rooms.read(GAME_ID, new AbortController().signal)).rejects.toMatchObject({
      kind: "cancelled",
    });
  });
});
