import { type AiApi, ApiFailure, type NeurochessClient } from "@neurochess/client";

export { type AiApi, AiRequestFailure } from "@neurochess/client";

export function createMatchApi({ auth, games, providers }: NeurochessClient): AiApi {
  return {
    bootstrap: auth.bootstrapGuest,
    discover: providers.discover,
    create: games.create,
    details: games.getDetails,
    unfinished: games.unfinished,
    snapshot: games.getSnapshot,
    move: games.move,
    lifecycle: games.lifecycle,
    replay: games.replay,
    pgn: games.pgn,
    turn: games.turn,
    async controller(command, signal, current) {
      if (command.action !== "heartbeat" || !current) return games.controller(command, signal);
      if (command.gameId.toLowerCase() !== current.gameId) throw new ApiFailure("malformed");
      return games.heartbeat(current, command.controllerId, signal);
    },
    invocations(gameId, signal, previous) {
      return previous
        ? games.pollInvocations(gameId, previous, signal)
        : games.invocations(gameId, signal);
    },
  };
}
