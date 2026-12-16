import type {
  GamePgnResponse,
  GameReplayResponse,
  GameSnapshot,
  LifecycleCommand,
  MoveCommand,
} from "@neurochess/contracts";

export interface GameCommandApi {
  bootstrap(this: void, signal: AbortSignal): Promise<void>;
  snapshot(this: void, gameId: string, signal: AbortSignal): Promise<GameSnapshot>;
  move(this: void, command: MoveCommand, signal: AbortSignal): Promise<GameSnapshot>;
  lifecycle(this: void, command: LifecycleCommand, signal: AbortSignal): Promise<GameSnapshot>;
  replay(this: void, gameId: string, signal: AbortSignal): Promise<GameReplayResponse>;
  pgn(this: void, gameId: string, signal: AbortSignal): Promise<GamePgnResponse>;
}
