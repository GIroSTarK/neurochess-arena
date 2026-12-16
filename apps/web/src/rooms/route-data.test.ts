import { createMemoryRouter, RouterContextProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createAuthApi } from "../api/auth-client";
import { RouteNavigation } from "../routing/route-navigation";
import { RouteRuntime } from "../routing/route-runtime";
import { errorResponse, GAME_ID, jsonResponse, requestBody, requestPath } from "../test/fixtures";
import { createHttpMock, type HttpRoutes } from "../test/http";
import { INVITATION, joinedRoom, roomProfile, roomSession, waitingRoom } from "../test/rooms";
import { waitForRouterInitialization } from "../test/router";

import { consumeRoomInvitation } from "./invitation";
import { roomRouteData } from "./route-data";

const cleanups: (() => void)[] = [];
function setup(path = "/rooms", routes: HttpRoutes = {}, account = true) {
  window.history.replaceState(null, "", path);
  const entry = consumeRoomInvitation();
  const http = createHttpMock({
    "GET /api/auth/get-session": () => jsonResponse(account ? roomSession : null),
    "GET /profile": () => jsonResponse(roomProfile),
    "GET /games/unfinished": () => jsonResponse({ game: null }),
    "POST /rooms/invitations/resolve": () => jsonResponse({ status: "joinable" }),
    ...routes,
  });
  vi.stubGlobal("fetch", http.fetch);
  const runtime = new RouteRuntime(createAuthApi("http://localhost:3001"));
  const navigation = new RouteNavigation();
  const feature = roomRouteData(
    { apiBaseUrl: "http://localhost:3001", runtime, navigation },
    entry,
  );
  const router = createMemoryRouter(
    [
      { id: "rooms-setup", path: "/rooms", ...feature.setup },
      { path: "/rooms/join", ...feature.join },
      { path: "/games/:gameId" },
      { path: "*" },
    ],
    { initialEntries: [window.location.pathname] },
  );
  const unsubscribe = router.subscribe((state) => {
    runtime.navigating(state.navigation.location ?? state.location);
    navigation.departing(state.navigation.location ?? state.location);
  });
  cleanups.push(() => {
    unsubscribe();
    router.dispose();
    feature.dispose();
    runtime.dispose();
    http.assertNoUnexpectedRequests();
  });
  const submit = async (intent: string, extra: Record<string, string> = {}) => {
    const formData = new FormData();
    for (const [key, value] of Object.entries({
      intent,
      generation: String(runtime.account.getSnapshot().revision),
      expectedIdentity: account ? roomSession.user.id : "guest",
      ...extra,
    })) {
      formData.set(key, value);
    }
    await router.navigate(router.state.location.pathname, { formMethod: "post", formData });
  };
  return { feature, runtime, router, http, submit, navigation };
}
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("room entry route data", () => {
  it.each(["guest", "account"])(
    "discovers only the %s's authorized game ID on room setup",
    async (access) => {
      const { router, runtime, http } = setup(
        "/rooms",
        {
          "GET /games/unfinished": () =>
            jsonResponse({
              game: {
                snapshot: joinedRoom().snapshot,
                configuration: {
                  mode: "human_vs_human",
                  seats: { white: { type: "human" }, black: { type: "human" } },
                },
              },
            }),
        },
        access === "account",
      );
      await waitForRouterInitialization(router);
      const expectedIdentity = access === "account" ? roomSession.user.id : "guest";
      expect(router.state.loaderData["rooms-setup"]).toEqual({
        generation: runtime.account.getSnapshot().revision,
        data: {
          access,
          expectedIdentity,
          existingGameId: GAME_ID,
        },
      });
      const reads = http.fetch.mock.calls.filter(
        ([url]) => requestPath(url) === "/games/unfinished",
      );
      expect(reads).toHaveLength(1);
      expect(new Headers(reads[0]?.[1]?.headers).get("x-neurochess-expected-account")).toBe(
        expectedIdentity,
      );
      expect(http.fetch.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
    },
  );

  it("treats an absent guest session as empty room setup without bootstrap", async () => {
    const { router, feature, http } = setup(
      "/rooms",
      {
        "GET /games/unfinished": () => errorResponse("UNAUTHORIZED", 401),
      },
      false,
    );
    await waitForRouterInitialization(router);
    expect(router.state.loaderData["rooms-setup"]).toMatchObject({
      data: {
        access: "guest",
        existingGameId: null,
      },
    });
    expect(feature.memory.getSnapshot().issue).toBeNull();
    expect(http.fetch.mock.calls.map(([url]) => requestPath(url))).toContain("/games/unfinished");
  });

  it("requires sign-in after account expiry without discovering a guest game", async () => {
    sessionStorage.setItem("neurochess.account-intent", "account");
    const { router, http } = setup("/rooms", {}, false);
    await waitForRouterInitialization(router);
    expect(router.state.loaderData["rooms-setup"]).toMatchObject({
      data: {
        access: "required",
        existingGameId: null,
      },
    });
    expect(http.fetch.mock.calls.map(([url]) => requestPath(url))).toEqual([
      "/api/auth/get-session",
    ]);
  });

  it("keeps the creation operation and color through a lost reply, throttling and client recreation", async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const operationId = crypto.randomUUID();
    let attempt = 0;
    const { router, feature, http, submit } = setup("/rooms", {
      "POST /rooms/creation-operation": () =>
        jsonResponse({ operationId, expiresAt: new Date(now + 600_000).toISOString() }),
      "POST /rooms": () => {
        attempt++;
        if (attempt === 1) throw new Error("lost acknowledgement");
        if (attempt === 2) {
          return new Response(null, { status: 429, headers: { "Retry-After": "2" } });
        }
        return jsonResponse({ room: waitingRoom("black"), invitation: INVITATION });
      },
    });
    await waitForRouterInitialization(router);
    await submit("create", { ownerColor: "black" });
    await submit("retry-create");
    expect(feature.memory.getSnapshot()).toMatchObject({ issue: "limited", pending: "create" });
    await submit("retry-create");
    expect(attempt).toBe(2);
    now += 2001;
    await submit("retry-create");
    expect(router.state.location.pathname).toBe(`/games/${GAME_ID}`);
    const requests = http.fetch.mock.calls
      .filter(([url]) => requestPath(url) === "/rooms")
      .map(([, init]) => JSON.parse(requestBody(init)) as unknown);
    expect(requests).toEqual(Array(3).fill({ operationId, ownerColor: "black" }));
    expect(
      http.fetch.mock.calls.filter(([url]) => requestPath(url) === "/rooms/creation-operation"),
    ).toHaveLength(1);
  });

  it("retains an accepted join command through rate-limited acknowledgement recovery", async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    let attempt = 0;
    const { router, feature, http, submit } = setup(
      `/rooms/join#invite=${INVITATION}`,
      {
        "POST /guest-session": () => jsonResponse({ status: "ready" }),
        "POST /rooms/join": () => {
          attempt++;
          if (attempt === 1) throw new Error("lost acknowledgement");
          if (attempt === 2) {
            return jsonResponse({ code: "RATE_LIMITED", message: "safe", requestId: "test" }, 429);
          }
          return jsonResponse(joinedRoom());
        },
      },
      false,
    );
    await waitForRouterInitialization(router);
    await submit("join");
    await submit("retry-join");
    expect(feature.memory.getSnapshot()).toMatchObject({ issue: "limited", pending: "join" });
    await submit("retry-join");
    expect(attempt).toBe(2);
    now += 60_001;
    await submit("retry-join");
    expect(router.state.location.pathname).toBe(`/games/${GAME_ID}`);
    const requests = http.fetch.mock.calls
      .filter(([url]) => requestPath(url) === "/rooms/join")
      .map(([, init]) => requestBody(init));
    expect(requests).toHaveLength(3);
    expect(new Set(requests).size).toBe(1);
  });
  it("coalesces simultaneous create actions before issuing a server operation", async () => {
    const operation = Promise.withResolvers<Response>();
    const { router, feature, runtime, http } = setup("/rooms", {
      "POST /rooms/creation-operation": () => operation.promise.then((value) => value.clone()),
      "POST /rooms": () => jsonResponse({ room: waitingRoom(), invitation: INVITATION }),
    });
    await waitForRouterInitialization(router);
    const invoke = () =>
      feature.setup.action({
        request: new Request("https://arena.test/rooms", {
          method: "POST",
          body: new URLSearchParams({
            intent: "create",
            ownerColor: "white",
            expectedIdentity: roomSession.user.id,
            generation: String(runtime.account.getSnapshot().revision),
          }),
        }),
        params: {},
        context: new RouterContextProvider(),
        url: new URL("https://arena.test/rooms"),
        pattern: "/rooms",
      });
    const first = invoke();
    const second = invoke();
    await vi.waitFor(() =>
      expect(
        http.fetch.mock.calls.filter(([url]) => requestPath(url).endsWith("creation-operation"))
          .length,
      ).toBeGreaterThan(0),
    );
    operation.resolve(
      jsonResponse({ operationId: GAME_ID, expiresAt: "2027-10-01T00:00:00.000Z" }),
    );
    await Promise.all([first, second]);
    expect(
      http.fetch.mock.calls.filter(([url]) => requestPath(url).endsWith("creation-operation")),
    ).toHaveLength(1);
    expect(http.fetch.mock.calls.filter(([url]) => requestPath(url) === "/rooms")).toHaveLength(1);
  });

  it.each(["success", "failure"])(
    "ignores a late resolution %s after the invitation input changes",
    async (outcome) => {
      const response = Promise.withResolvers<Response>();
      const { router, feature, http } = setup(
        `/rooms/join#invite=${INVITATION}`,
        {
          "POST /rooms/invitations/resolve": () => response.promise,
        },
        false,
      );
      await vi.waitFor(() =>
        expect(http.fetch.mock.calls.some(([url]) => requestPath(url).endsWith("/resolve"))).toBe(
          true,
        ),
      );
      feature.memory.setInput("invalid replacement");
      if (outcome === "success") response.resolve(jsonResponse({ status: "unavailable" }));
      else response.reject(new Error("offline"));
      await waitForRouterInitialization(router);
      expect(feature.memory.getSnapshot()).toMatchObject({ resolution: null, issue: null });
    },
  );

  it.each(["check", "join"])(
    "rejects a fresh join after %s reports the current invitation unavailable",
    async (source) => {
      const { router, feature, http, submit } = setup(
        "/rooms/join",
        {
          "POST /rooms/invitations/resolve": () =>
            jsonResponse({ status: source === "check" ? "unavailable" : "joinable" }),
          "POST /guest-session": () => jsonResponse({ status: "ready" }),
          "POST /rooms/join": () => errorResponse("ROOM_UNAVAILABLE", 409),
        },
        false,
      );
      await waitForRouterInitialization(router);
      feature.memory.setInput(INVITATION);
      await submit("resolve");
      if (source === "join") await submit("join");
      expect(feature.memory.getSnapshot()).toMatchObject({
        resolution: "unavailable",
        issue: null,
        pending: null,
      });
      await submit("join");
      const writes = http.fetch.mock.calls
        .map(([url]) => requestPath(url))
        .filter((path) => path === "/guest-session" || path === "/rooms/join");
      expect(writes).toEqual(source === "check" ? [] : ["/guest-session", "/rooms/join"]);
    },
  );

  it("reports a failed recheck without suggesting admission recovery", async () => {
    let offline = false;
    const { router, feature, submit } = setup(
      `/rooms/join#invite=${INVITATION}`,
      {
        "POST /rooms/invitations/resolve": () => {
          if (offline) throw new Error("offline");
          return jsonResponse({ status: "unavailable" });
        },
      },
      false,
    );
    await waitForRouterInitialization(router);
    offline = true;
    await submit("resolve");
    expect(feature.memory.getSnapshot()).toMatchObject({
      resolution: "unavailable",
      issue: "checkFailed",
      pending: null,
    });
    offline = false;
    await router.revalidate();
    expect(feature.memory.getSnapshot()).toMatchObject({ resolution: "unavailable", issue: null });
  });

  it.each([
    ["ROOM_SELF_JOIN", "self", 409],
    ["ROOM_ACCOUNT_UNVERIFIED", "unverified", 403],
    ["RATE_LIMITED", "limited", 429],
    ["UNAUTHORIZED", "access", 401],
    ["GAME_CONFLICT", "occupied", 409],
  ] as const)(
    "shows bounded %s admission feedback without exposing another game's snapshot",
    async (code, issue, status) => {
      const { router, feature, submit } = setup(
        `/rooms/join#invite=${INVITATION}`,
        {
          "POST /guest-session": () => jsonResponse({ status: "ready" }),
          "POST /rooms/join": () =>
            jsonResponse(
              {
                code,
                message: "private-error-canary",
                requestId: "test",
                ...(code === "GAME_CONFLICT" ? { currentSnapshot: waitingRoom().snapshot } : {}),
              },
              status,
            ),
        },
        false,
      );
      await waitForRouterInitialization(router);
      await submit("join");
      expect(feature.memory.getSnapshot()).toMatchObject({ issue, room: null });
      expect(
        JSON.stringify({ state: feature.memory.getSnapshot(), loaders: router.state.loaderData }),
      ).not.toContain("private-error-canary");
      if (issue === "access") expect(feature.memory.getSnapshot().input).toBe("");
    },
  );

  it("fences a committed creation response after departure", async () => {
    const response = Promise.withResolvers<Response>();
    const { router, feature, submit, http, navigation } = setup("/rooms", {
      "POST /rooms/creation-operation": () =>
        jsonResponse({ operationId: GAME_ID, expiresAt: "2027-10-01T00:00:00.000Z" }),
      "POST /rooms": () => response.promise,
    });
    await waitForRouterInitialization(router);
    const action = submit("create", { ownerColor: "black" });
    await vi.waitFor(() =>
      expect(http.fetch.mock.calls.some(([url]) => requestPath(url) === "/rooms")).toBe(true),
    );
    navigation.departing({ pathname: "/auth/sign-in", search: "" });
    response.resolve(jsonResponse({ room: waitingRoom("black"), invitation: INVITATION }));
    await action;
    expect(feature.memory.getSnapshot()).toMatchObject({
      room: null,
      issuedInvitation: null,
      pending: null,
    });
  });
  it("resolves a fragment invitation without guest bootstrap or private reads", async () => {
    const { router, feature, http } = setup(`/rooms/join#invite=${INVITATION}`, {}, false);
    await waitForRouterInitialization(router);
    expect(feature.memory.getSnapshot().resolution).toBe("joinable");
    expect(
      JSON.stringify({ loaders: router.state.loaderData, location: router.state.location }),
    ).not.toContain(INVITATION);
    expect(http.fetch.mock.calls.map(([url]) => requestPath(url))).toEqual(
      expect.arrayContaining(["/rooms/invitations/resolve"]),
    );
    expect(http.fetch.mock.calls.some(([url]) => requestPath(url).includes("guest-session"))).toBe(
      false,
    );
  });

  it("recovers a lost creation acknowledgement with the same operation and chosen color", async () => {
    let creates = 0;
    const { router, feature, http, submit } = setup("/rooms", {
      "POST /rooms/creation-operation": () =>
        jsonResponse({ operationId: GAME_ID, expiresAt: "2027-10-01T00:00:00.000Z" }),
      "POST /rooms": () => {
        if (++creates === 1) throw new Error("lost acknowledgement");
        return jsonResponse({ room: waitingRoom("black"), invitation: null });
      },
    });
    await waitForRouterInitialization(router);
    await submit("create", { ownerColor: "black" });
    expect(feature.memory.getSnapshot()).toMatchObject({ issue: "uncertain", pending: "create" });
    await submit("create", { ownerColor: "white" });
    expect(creates).toBe(1);
    await submit("retry-create");
    expect(router.state.location.pathname).toBe(`/games/${GAME_ID}`);
    expect(feature.memory.getSnapshot()).toMatchObject({
      room: { ownerColor: "black" },
      issuedInvitation: null,
    });
    const bodies = http.fetch.mock.calls
      .filter(([url]) => requestPath(url).endsWith("/rooms"))
      .map(([, init]) => JSON.parse(requestBody(init)) as unknown);
    expect(bodies).toEqual([
      { operationId: GAME_ID, ownerColor: "black" },
      { operationId: GAME_ID, ownerColor: "black" },
    ]);
    expect(
      http.fetch.mock.calls.filter(([url]) => requestPath(url).endsWith("creation-operation")),
    ).toHaveLength(1);
  });

  it("bootstraps only the explicit guest join and retries the identical admission without another bootstrap", async () => {
    let joins = 0;
    const { router, feature, http, submit } = setup(
      `/rooms/join#invite=${INVITATION}`,
      {
        "POST /rooms/invitations/resolve": () =>
          jsonResponse({ status: joins ? "unavailable" : "joinable" }),
        "POST /guest-session": () => jsonResponse({ status: "ready" }),
        "POST /rooms/join": () => {
          if (++joins === 1) throw new Error("lost join acknowledgement");
          return jsonResponse(joinedRoom());
        },
      },
      false,
    );
    await waitForRouterInitialization(router);
    await submit("join");
    expect(feature.memory.getSnapshot()).toMatchObject({ issue: "uncertain", pending: "join" });
    await router.revalidate();
    expect(feature.memory.getSnapshot().resolution).toBe("unavailable");
    await submit("retry-join");
    expect(router.state.location.pathname).toBe(`/games/${GAME_ID}`);
    expect(feature.memory.getSnapshot().input).toBe("");
    const bodies = http.fetch.mock.calls
      .filter(([url]) => requestPath(url).endsWith("/rooms/join"))
      .map(([, init]) => requestBody(init));
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toBe(bodies[1]);
    expect(
      http.fetch.mock.calls.filter(([url]) => requestPath(url).endsWith("guest-session")),
    ).toHaveLength(1);
    expect(
      JSON.stringify({
        actions: router.state.actionData,
        loaders: router.state.loaderData,
        location: router.state.location,
      }),
    ).not.toContain(INVITATION);
  });

  it.each(["departure", "pagehide", "identity"])(
    "clears invitations and fences late reads on %s",
    async (reason) => {
      const pending = Promise.withResolvers<Response>();
      const { router, feature, runtime, navigation } = setup(`/rooms/join#invite=${INVITATION}`, {
        "POST /rooms/invitations/resolve": () => pending.promise,
      });
      await vi.waitFor(() => expect(runtime.account.getSnapshot().phase).toBe("account"));
      if (reason === "departure") navigation.departing({ pathname: "/auth/sign-in", search: "" });
      else if (reason === "pagehide") window.dispatchEvent(new Event("pagehide"));
      else await runtime.account.chooseGuest();
      pending.resolve(jsonResponse({ status: "joinable" }));
      await waitForRouterInitialization(router);
      expect(feature.memory.getSnapshot()).toMatchObject({
        input: "",
        room: null,
        resolution: null,
      });
    },
  );

  it("hands the room and invitation to the game owner without exposing them to router results", async () => {
    const room = waitingRoom("black");
    const { router, feature, http, submit } = setup("/rooms", {
      "POST /rooms/creation-operation": () =>
        jsonResponse({ operationId: GAME_ID, expiresAt: "2027-10-01T00:00:00.000Z" }),
      "POST /rooms": () => jsonResponse({ room, invitation: INVITATION }),
    });
    await waitForRouterInitialization(router);
    await submit("create", { ownerColor: "black" });
    expect(feature.peekHandoff(GAME_ID)).toEqual(room);
    expect(
      JSON.stringify({ loaders: router.state.loaderData, location: router.state.location }),
    ).not.toContain(INVITATION);
    expect(feature.takeInvitation(crypto.randomUUID())).toBeNull();
    expect(feature.takeInvitation(GAME_ID)).toBe(INVITATION);
    expect(feature.takeInvitation(GAME_ID)).toBe(INVITATION);
    await Promise.resolve();
    expect(feature.peekHandoff(GAME_ID)).toBeNull();
    expect(feature.takeInvitation(GAME_ID)).toBeNull();
    expect(feature.memory.getSnapshot()).toMatchObject({ room: null, issuedInvitation: null });
    expect(http.fetch.mock.calls.some(([url]) => requestPath(url) === `/rooms/${GAME_ID}`)).toBe(
      false,
    );
  });
});
