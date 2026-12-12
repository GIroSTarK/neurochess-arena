import { randomBytes, randomUUID } from "node:crypto";

import { createGame } from "@neurochess/chess";

import { positionOf, transportSnapshot } from "../src/games/command-persistence.js";
import { createGameService } from "../src/games/service.js";
import type { Principal } from "../src/identity/principal.js";

import { AccountGameHarness } from "./account-game-helpers.js";
import { FOOLS_MATE, type TestApi } from "./helpers.js";

export class RoomHistoryHarness extends AccountGameHarness {
  async waitingRoom(ownerColor: "white" | "black" = "white") {
    const api = await this.createAuthenticatedApi();
    const owner = await this.account(api);
    const digest = randomBytes(32).toString("hex");
    const room = await this.seedRoom(api, owner.principal.userId, ownerColor, {
      state: "waiting",
      digest,
    });
    return { api, owner, digest, ...room };
  }

  async room(
    options: {
      state?: "active" | "completed" | "aborted";
      guest?: boolean;
      ownerColor?: "white" | "black";
    } = {},
  ) {
    const api = await this.createAuthenticatedApi();
    const owner = await this.account(api);
    const opponent = options.guest ? await this.guest(api) : await this.account(api);
    const room = await this.seedRoom(api, owner.principal.userId, options.ownerColor ?? "white", {
      state: options.state ?? "completed",
      opponent: opponent.principal,
    });
    return { api, owner, opponent, ...room };
  }

  private async seedRoom(
    api: TestApi,
    ownerId: string,
    ownerColor: "white" | "black",
    room:
      | { state: "waiting"; digest: string }
      | { state: "active" | "completed" | "aborted"; opponent: Principal },
  ) {
    const { state } = room;
    const gameId = randomUUID();
    this.roomIds.add(gameId);
    const domain = createGame();
    domain.start();
    if (state === "waiting") domain.pause();
    if (state === "completed") for (const move of FOOLS_MATE) domain.playMove(move);
    if (state === "aborted") domain.abort();
    const snapshot = transportSnapshot(gameId, domain.snapshot().moves.length, domain.snapshot());
    await api.repository.write(async (tx) => {
      await tx.insertGame(
        {
          id: gameId,
          ownerUserId: ownerId,
          mode: "human_vs_human",
          ...positionOf(snapshot),
        },
        (["white", "black"] as const).map((color) => ({
          gameId,
          color,
          seatType: "human",
          ...(color === ownerColor
            ? { userId: ownerId }
            : state === "waiting"
              ? {}
              : room.opponent.kind === "account"
                ? { userId: room.opponent.userId }
                : { guestSessionId: room.opponent.guestSessionId }),
        })),
      );
      await tx.insertRoom({
        gameId,
        ownerColor,
        state: state === "waiting" ? "waiting" : "joined",
        joinedAt: state === "waiting" ? null : new Date(),
        invitationDigest: state === "waiting" ? room.digest : null,
      });
      for (const move of snapshot.moves) {
        const commandId = randomUUID();
        await tx.appendMove({ ...move, gameId, commandId, version: move.ply });
        await tx.appendCommand({ gameId, commandId, kind: "move", version: move.ply });
      }
    });
    const service = createGameService(api.repository, { nodeEnv: "test", sandboxEnabled: false });
    return { snapshot, service };
  }
}
