import { performance } from "node:perf_hooks";
import { isDeepStrictEqual } from "node:util";

import type { RoomServerMessage, RoomView } from "@neurochess/contracts";

import { GameRequestError } from "../games/errors.js";
import type { Principal } from "../identity/principal.js";
import { observe, type Operations } from "../monitoring/operations.js";
import { RoomRequestError } from "../rooms/errors.js";
import type { RoomProjection, RoomService } from "../rooms/service.js";

import type { RoomPresence } from "./presence.js";

interface SynchronizationOptions {
  operations?: Operations | undefined;
  rooms: RoomService;
  principal: Principal;
  gameId: string;
  presence: RoomPresence;
  deliveryMs: number;
  send: (message: RoomServerMessage) => boolean;
  close: (code: number, message?: RoomServerMessage) => void;
  synchronized: () => void;
}

function roomProjection(view: RoomView): RoomProjection {
  return {
    version: view.snapshot.version,
    gameState: view.snapshot.state,
    state: view.state,
    ownerColor: view.ownerColor,
    invitationAvailable: view.invitationAvailable,
    viewer: view.viewer,
    players: view.players,
  };
}

export function createRoomSynchronization(options: SynchronizationOptions) {
  const { rooms, principal, gameId, presence, send, close } = options;
  let stopped = false;
  let running = false;
  let pending = false;
  let accessCheckPending = false;
  let reconciliationPending = false;
  let last: RoomProjection | undefined;
  let lastPresence: string | undefined;
  let presenceSequence = 0;
  let leave: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isStopped = () => stopped;

  async function drain() {
    if (running || stopped) return;
    running = true;

    try {
      while (pending && !isStopped()) {
        pending = false;
        const reconcile = reconciliationPending;
        const started = performance.now();
        reconciliationPending = false;
        timer = setTimeout(() => close(1013), options.deliveryMs);
        timer.unref();
        // The unchanged path checks access in the same fresh statement as the projection.
        accessCheckPending = false;
        let room: RoomView | undefined;

        if (!last || !isDeepStrictEqual(last, await rooms.currentProjection(principal, gameId))) {
          if (isStopped()) return;
          room = await rooms.read(principal, gameId);
          accessCheckPending = true;
        }

        // A snapshot cannot authorize delivery. A publication or presence change
        // during the check also fences its result, even if the revision is unchanged.
        while (accessCheckPending && !isStopped()) {
          accessCheckPending = false;
          await rooms.authorize(principal, gameId);
        }

        if (isStopped()) return;

        if (room) {
          if (last && room.snapshot.version < last.version) {
            clearTimeout(timer);
            continue;
          }

          const projection = roomProjection(room);

          if (!isDeepStrictEqual(last, projection)) {
            if (!send({ protocol: 1, type: !last || reconcile ? "snapshot" : "update", room })) {
              return;
            }

            options.synchronized();
            leave ??= presence.join(gameId, room.viewer.color);
          }

          last = projection;
        }

        if (isStopped()) return;
        const online = presence.read(gameId);
        const presenceProjection = JSON.stringify(online);

        if (presenceProjection !== lastPresence) {
          if (
            !send({ protocol: 1, type: "presence", gameId, sequence: ++presenceSequence, online })
          ) {
            return;
          }

          lastPresence = presenceProjection;
        }

        if (reconcile && last) {
          if (!send({ protocol: 1, type: "revision", gameId, version: last.version })) return;
          observe(options.operations, (sink) =>
            sink.duration("roomReconciliation", performance.now() - started),
          );
        }

        clearTimeout(timer);
      }
    } catch (error) {
      if (error instanceof GameRequestError || error instanceof RoomRequestError) {
        close(1008, { protocol: 1, type: "access_lost" });
      } else {
        close(1011, { protocol: 1, type: "error", code: "UNAVAILABLE" });
      }
    } finally {
      clearTimeout(timer);
      running = false;
    }
  }

  return {
    refresh(reconcile = false) {
      if (stopped) return;
      // Coalesce invalidations, never queue private payloads or concurrent reads.
      pending = true;
      accessCheckPending ||= !reconcile;
      reconciliationPending ||= reconcile;
      void drain();
    },
    stop() {
      stopped = true;
      pending = false;
      clearTimeout(timer);
      leave?.();
    },
  };
}
