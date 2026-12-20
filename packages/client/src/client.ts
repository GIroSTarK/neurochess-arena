import {
  type AiControlledTurnCommand,
  type AnalysisSample,
  expectedAccountSchema,
  type GameSnapshot,
  type InvocationReport,
  type ProfileUpdateRequest,
  type ProviderCredentialSource,
} from "@neurochess/contracts";

import { createAnalysisApi } from "./analysis.js";
import { AccountFailure, createAuthApi } from "./auth.js";
import { createCredentialApi } from "./credentials.js";
import { ApiFailure } from "./errors.js";
import { createGames } from "./games.js";
import type { PublicIdentity, VerifyIdentity } from "./identity.js";
import { createRoomOperations } from "./room-game.js";
import { createRoomApi } from "./rooms.js";
import { apiOrigin, validated } from "./transport/http.js";
import { createRoomRealtime, type RoomSocket } from "./transport/websocket.js";

export interface ClientOptions {
  readonly origin: string;
  /** The observed account UUID or the literal "guest". Cookies provide authority. */
  readonly expectedIdentity: string;
  readonly signal: AbortSignal;
  readonly fetch?: typeof fetch;
  readonly createSocket?: (url: string) => RoomSocket;
  readonly verify?: VerifyIdentity;
  readonly onAccessLost?: () => void;
}

export function createClient(options: ClientOptions) {
  const invalid = () => new ApiFailure("local", "INVALID_REQUEST");
  const origin = apiOrigin(options.origin, invalid).origin;
  const expected = validated(
    expectedAccountSchema.unwrap(),
    options.expectedIdentity,
    invalid,
  ).toLowerCase();
  const { signal: lifetime, fetch: fetcher, verify } = options;
  const identity: PublicIdentity = {
    intent: expected === "guest" ? "guest" : "account",
    expectedAccount: expected,
    signal: lifetime,
    verify: (signal = lifetime) => verify?.(signal) ?? Promise.resolve(),
    ...(options.onAccessLost ? { lost: options.onAccessLost } : {}),
  };
  const transport = { identity, ...(fetcher ? { fetch: fetcher } : {}) };
  const auth = createAuthApi(origin, transport);
  const credentials = createCredentialApi(origin, identity, fetcher);
  const games = createGames(origin, transport);
  const rooms = createRoomApi(origin, transport);
  const roomGame = createRoomOperations(origin, identity, fetcher);
  const realtime = createRoomRealtime(origin, identity, options.createSocket);
  const analysis = createAnalysisApi(origin, identity, fetcher);

  function account() {
    if (identity.intent !== "account") throw new AccountFailure("AUTH_UNAUTHORIZED");
    return expected;
  }

  function operation<T>(call: (signal: AbortSignal) => Promise<T>) {
    return async (signal = lifetime) => call(signal);
  }
  function withInput<Input, T>(call: (input: Input, signal: AbortSignal) => Promise<T>) {
    return async (input: Input, signal = lifetime) => call(input, signal);
  }

  return {
    auth: {
      session: operation(auth.session),
      bootstrapGuest: operation(games.bootstrap),
      register: withInput(auth.register),
      signIn: withInput(auth.signIn),
      social: withInput(auth.social),
      resend: withInput(auth.resend),
      forgot: withInput(auth.forgot),
      async reset(this: void, token: string, newPassword: string, signal = lifetime) {
        return auth.reset(token, newPassword, signal);
      },
      signOut: operation((signal) => auth.signOut(signal, account())),
      deleteAccount: operation((signal) => auth.deleteAccount(signal, account())),
    },
    profiles: {
      get: operation((signal) => auth.profile(signal, account())),
      onboard: withInput((value: ProfileUpdateRequest & { username: string }, signal) =>
        auth.saveProfile(value, true, signal, account()),
      ),
      update: withInput((value: ProfileUpdateRequest, signal) =>
        auth.saveProfile(value, false, signal, account()),
      ),
    },
    credentials: {
      list: operation(credentials.list),
      save: withInput(credentials.save),
      revoke: withInput(credentials.revoke),
      clear: operation(credentials.clear),
    },
    providers: { discover: withInput(games.discover) },
    games: {
      create: withInput(games.create),
      unfinished: operation(games.unfinished),
      getDetails: withInput(games.details),
      getSnapshot: withInput(games.snapshot),
      move: withInput(games.move),
      lifecycle: withInput(games.lifecycle),
      controller: withInput(games.controller),
      heartbeat(current: GameSnapshot, controllerId: string, signal = lifetime) {
        return games.controller(
          { action: "heartbeat", gameId: current.gameId, controllerId },
          signal,
          current,
        );
      },
      async turn(
        this: void,
        command: AiControlledTurnCommand,
        credential: ProviderCredentialSource,
        signal = lifetime,
      ) {
        return games.turn(command, credential, signal);
      },
      invocations: withInput(games.invocations),
      pollInvocations(gameId: string, previous: InvocationReport, signal = lifetime) {
        return games.invocations(gameId, signal, previous);
      },
      replay: withInput(games.replay),
      pgn: withInput(games.pgn),
    },
    history: {
      list: withInput(games.history),
      deleteGame: withInput(games.deleteGame),
      clear: operation(games.clearHistory),
    },
    rooms: {
      operation: operation(rooms.operation),
      create: withInput(rooms.create),
      resolve: withInput(rooms.resolve),
      join: withInput(rooms.join),
      read: withInput(roomGame.read),
      invitation: withInput(roomGame.invitation),
      connect: realtime.connect,
    },
    analysis: {
      async read(this: void, gameId: string, cursor?: string, signal = lifetime) {
        return analysis.read(gameId, cursor, signal);
      },
      async write(
        this: void,
        gameId: string,
        samples: readonly AnalysisSample[],
        signal = lifetime,
      ) {
        return analysis.write(gameId, samples, signal);
      },
    },
  };
}

export type NeurochessClient = ReturnType<typeof createClient>;
