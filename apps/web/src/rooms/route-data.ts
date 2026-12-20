import { createClient, RoomFailure } from "@neurochess/client";
import { chessColorSchema, type RoomView } from "@neurochess/contracts";
import { replace } from "react-router";
import { z } from "zod";

import { ApiFailure, RequestRateLimitFailure } from "../api/failures";
import { clientFor } from "../api/identity";
import { discoverUnfinishedGame } from "../api/public-game-client";
import type { AppRouteContext } from "../routing/route-context";
import {
  protectedLoader,
  routeAction,
  selfPostRevalidation,
  strictFormIntent,
} from "../routing/route-data";
import type { PublicAccess, ScopedRouteData } from "../routing/route-runtime";
import { gameHref } from "../routing/route-urls";

import { RoomEntryMemory, type RoomIssue } from "./entry-memory";
import { parseInvitation, type RoomInvitationEntry } from "./invitation";

export type RoomEntryData = ScopedRouteData<{
  access: PublicAccess;
  expectedIdentity: string;
  existingGameId: string | null;
}>;

const sequence = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().nonnegative());
const expectation = {
  generation: sequence,
  expectedIdentity: z.union([z.uuid(), z.literal("guest"), z.literal("none")]),
};
const intentSchema = z.discriminatedUnion("intent", [
  z.strictObject({ intent: z.literal("create"), ownerColor: chessColorSchema, ...expectation }),
  ...(["resolve", "join", "retry-create", "retry-join"] as const).map((intent) =>
    z.strictObject({ intent: z.literal(intent), ...expectation }),
  ),
]);
type Pending =
  | { kind: "create"; operationId: string; ownerColor: "white" | "black" }
  | { kind: "join"; invitation: string; commandId: string; bootstrapped: boolean };

function issueFor(error: unknown): RoomIssue {
  if (error instanceof RequestRateLimitFailure) return "limited";
  if (
    !(error instanceof RoomFailure || error instanceof ApiFailure) ||
    (error.kind !== "api" && error.kind !== "local")
  ) {
    return "uncertain";
  }
  switch (error.code) {
    case "GAME_CONFLICT":
      return "occupied";
    case "UNAUTHORIZED":
    case "PROFILE_REQUIRED":
      return "access";
    case "ROOM_ACCOUNT_UNVERIFIED":
      return "unverified";
    case "ROOM_SELF_JOIN":
      return "self";
    case "RATE_LIMITED":
      return "limited";
    case "ROOM_OPERATION_UNAVAILABLE":
    case "ROOM_OPERATION_CONFLICT":
      return "operation";
    case "INTERNAL_SERVER_ERROR":
      return "uncertain";
    default:
      return "unavailable";
  }
}

function invitationCheckIssue(error: unknown): RoomIssue {
  return issueFor(error) === "limited" ? "limited" : "checkFailed";
}

export function roomRouteData(
  {
    apiBaseUrl,
    runtime,
    navigation,
  }: Pick<AppRouteContext, "apiBaseUrl" | "runtime" | "navigation">,
  bootstrap?: RoomInvitationEntry,
) {
  // Public invitation resolution is also available before sign-in or onboarding.
  const resolveInvitation = (invitation: string, signal: AbortSignal) =>
    createClient({ origin: apiBaseUrl, expectedIdentity: "guest", signal }).rooms.resolve(
      invitation,
    );
  const memory = new RoomEntryMemory(bootstrap?.read() ?? null);
  bootstrap?.retire();
  let generation: number | null = null;
  let pending: Pending | null = null;
  let handoff: string | null = null;
  let location: string | null = null;
  let invitationHandoff = false;
  const clear = () => {
    pending = null;
    handoff = null;
    invitationHandoff = false;
    bootstrap?.retire();
    memory.clear();
  };
  const unsubscribeInvitation = bootstrap?.subscribe(() => {
    const invitation = bootstrap.read();
    clear();
    if (invitation) {
      invitationHandoff = true;
      memory.setInput(invitation);
    }
  });
  const unsubscribeIdentity = runtime.account.subscribe(() => {
    if (generation !== null && generation !== runtime.account.getSnapshot().revision) {
      generation = runtime.account.getSnapshot().revision;
      clear();
    }
  });
  const unsubscribeNavigation = navigation.subscribe((destination) => {
    const next = destination.pathname + destination.search;
    if (next === location) {
      invitationHandoff = false;
      return;
    }
    const adopting =
      (handoff !== null && next === gameHref("arena", handoff)) ||
      (invitationHandoff && next === "/rooms/join");
    if (location !== null && !adopting) clear();
    invitationHandoff = false;
    location = next;
  });
  window.addEventListener("pagehide", clear);

  const acceptRoom = (room: RoomView, invitation: string | null = null) => {
    memory.update({
      room,
      issuedInvitation: invitation,
      input: "",
      resolution: null,
      issue: null,
      pending: null,
    });
    pending = null;
  };
  const loader = (kind: "setup" | "join") =>
    protectedLoader(async ({ request }): Promise<RoomEntryData | null> => {
      const resolved = await runtime.resolvePublicIdentity(request.signal, true);
      generation = resolved.generation;
      const { access, identity } = resolved;
      // Resolving the session can clear room memory and replace its signal.
      const signal = AbortSignal.any([
        request.signal,
        memory.signal,
        ...(identity ? [identity.signal] : []),
      ]);
      const cancelled = () => signal.aborted;
      const result = (existingGameId: string | null = null) =>
        runtime.publicResult(resolved.generation, {
          access,
          expectedIdentity: identity?.expectedAccount ?? "none",
          existingGameId,
        });
      // A stale generation lets the router re-read this entry after an identity change.
      const cancelledResult = () =>
        !request.signal.aborted && identity?.signal.aborted ? result() : null;
      if (cancelled()) return cancelledResult();
      const input = memory.getSnapshot().input;
      try {
        if (kind === "join") {
          const invitation = parseInvitation(input, window.location.origin);
          if (invitation) {
            const response = await resolveInvitation(invitation, signal);
            if (!cancelled() && memory.getSnapshot().input === input) {
              const { issue } = memory.getSnapshot();
              memory.update({
                resolution: response.status,
                issue: !pending && (issue === "checkFailed" || issue === "limited") ? null : issue,
              });
            }
          }
        } else if (identity) {
          const existing = await discoverUnfinishedGame(
            clientFor(apiBaseUrl, identity),
            identity.intent,
            signal,
          );
          return cancelled() ? cancelledResult() : result(existing?.snapshot.gameId ?? null);
        }
        return cancelled() ? cancelledResult() : result();
      } catch (error) {
        if (cancelled()) return cancelledResult();
        if (kind === "setup") memory.update({ issue: issueFor(error), room: null });
        else if (!pending && memory.getSnapshot().input === input) {
          memory.update({ issue: invitationCheckIssue(error) });
        }
        return result();
      }
    });

  const action = routeAction(runtime, async ({ request }, scope): Promise<Response | null> => {
    if (memory.getSnapshot().busy) return null;
    const input =
      request.method === "POST" ? strictFormIntent(await request.formData(), intentSchema) : null;
    if (memory.getSnapshot().busy) return null;
    if (!input) {
      memory.update({ issue: "invalid" });
      return null;
    }
    const lifetime = memory.signal;
    memory.update({ busy: true });
    try {
      const resolved = await scope.resolveIdentity(true);
      generation ??= resolved.generation;
      const { identity } = resolved;
      const signal = AbortSignal.any([
        scope.signal,
        lifetime,
        ...(identity ? [identity.signal] : []),
      ]);
      const cancelled = () => signal.aborted;
      if (cancelled()) return null;
      if (
        resolved.generation !== input.generation ||
        (identity?.expectedAccount ?? "none") !== input.expectedIdentity
      ) {
        memory.update({ issue: "access" });
        return null;
      }
      if (input.intent === "resolve") {
        if (pending) return null;
        const invitation = parseInvitation(memory.getSnapshot().input, window.location.origin);
        if (!invitation) {
          memory.update({ issue: "invalid", resolution: null });
          return null;
        }
        const response = await resolveInvitation(invitation, signal);
        if (!cancelled()) memory.update({ resolution: response.status, issue: null });
        return null;
      }
      if (
        !identity ||
        ((input.intent === "create" || input.intent === "retry-create") &&
          identity.intent !== "account")
      ) {
        memory.update({ issue: "access" });
        return null;
      }
      const { auth, rooms } = clientFor(apiBaseUrl, identity);
      if (input.intent === "create" || input.intent === "retry-create") {
        if (input.intent === "create") {
          if (pending) return null;
          const operation = await rooms.operation(signal);
          if (cancelled()) return null;
          pending = {
            kind: "create",
            operationId: operation.operationId,
            ownerColor: input.ownerColor,
          };
        }
        if (pending?.kind !== "create") {
          memory.update({ issue: "operation" });
          return null;
        }
        memory.update({ pending: "create", issue: null });
        const issued = await rooms.create(
          { operationId: pending.operationId, ownerColor: pending.ownerColor },
          signal,
        );
        if (cancelled()) return null;
        acceptRoom(issued.room, issued.invitation);
        handoff = issued.room.snapshot.gameId;
        return replace(gameHref("arena", handoff));
      }
      if (input.intent === "join") {
        const entry = memory.getSnapshot();
        if (pending || entry.resolution === "unavailable") return null;
        const invitation = parseInvitation(entry.input, window.location.origin);
        if (!invitation) {
          memory.update({ issue: "invalid" });
          return null;
        }
        pending = {
          kind: "join",
          invitation,
          commandId: crypto.randomUUID(),
          bootstrapped: identity.intent !== "guest",
        };
      }
      if (pending?.kind !== "join") {
        memory.update({ issue: "invalid" });
        return null;
      }
      memory.update({ pending: "join", issue: null });
      const command = pending;
      if (!command.bootstrapped) {
        await auth.bootstrapGuest(signal);
        if (cancelled()) return null;
        command.bootstrapped = true;
      }
      const room = await rooms.join(
        { invitation: command.invitation, commandId: command.commandId },
        signal,
      );
      if (cancelled()) return null;
      acceptRoom(room);
      handoff = room.snapshot.gameId;
      return replace(gameHref("arena", handoff));
    } catch (error) {
      if (scope.signal.aborted || lifetime.aborted) return null;
      if (
        pending?.kind === "join" &&
        error instanceof RoomFailure &&
        error.code === "ROOM_UNAVAILABLE"
      ) {
        pending = null;
        memory.update({ pending: null, resolution: "unavailable", issue: null });
        return null;
      }
      const issue = input.intent === "resolve" ? invitationCheckIssue(error) : issueFor(error);
      if (
        issue !== "uncertain" &&
        !((pending?.kind === "join" || pending?.kind === "create") && issue === "limited")
      ) {
        pending = null;
        memory.update({ pending: null });
      }
      if (issue === "access") clear();
      memory.update({ issue });
      return null;
    } finally {
      if (!lifetime.aborted) memory.update({ busy: false });
    }
  });

  return {
    memory,
    peekHandoff(gameId: string) {
      return handoff === gameId ? memory.getSnapshot().room : null;
    },
    takeInvitation: (gameId: string) => {
      if (handoff !== gameId) return null;
      const invitation = memory.getSnapshot().issuedInvitation;
      const lifetime = memory.signal;
      // StrictMode repeats the mounted owner's first effect before the microtask
      // boundary. Both setups adopt the same issuance; no later entry can reuse it.
      queueMicrotask(() => {
        if (!lifetime.aborted && handoff === gameId) clear();
      });
      return invitation;
    },
    setup: { loader: loader("setup"), action, shouldRevalidate: selfPostRevalidation("/rooms") },
    join: { loader: loader("join"), action, shouldRevalidate: selfPostRevalidation("/rooms/join") },
    dispose() {
      unsubscribeInvitation?.();
      bootstrap?.dispose();
      unsubscribeIdentity();
      unsubscribeNavigation();
      window.removeEventListener("pagehide", clear);
      clear();
    },
  };
}

export type RoomEntryFeature = ReturnType<typeof roomRouteData>;
