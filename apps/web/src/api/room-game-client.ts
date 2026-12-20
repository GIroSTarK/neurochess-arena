import { ApiFailure, type GameCommandApi, type NeurochessClient } from "@neurochess/client";

export type RoomGameApi = Pick<NeurochessClient["rooms"], "read" | "invitation"> &
  Pick<GameCommandApi, "move" | "lifecycle" | "replay" | "pgn">;

export function roomGameApi({ games, rooms }: NeurochessClient): RoomGameApi {
  return {
    read: rooms.read,
    invitation: rooms.invitation,
    move: games.move,
    async lifecycle(command, signal) {
      if (command.action !== "resign" && command.action !== "abort") {
        throw new ApiFailure("malformed");
      }
      return games.lifecycle(command, signal);
    },
    replay: games.replay,
    pgn: games.pgn,
  };
}
export type RoomRealtime = Pick<NeurochessClient["rooms"], "connect">;
