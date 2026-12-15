import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GAME_ID, jsonResponse, OTHER_GAME_ID, requestPath } from "../test/fixtures";
import { createHttpMock } from "../test/http";
import { renderApp } from "../test/render-app";

const session = {
  user: { id: GAME_ID, email: "private@example.com", emailVerified: true },
  session: { expiresAt: "2027-10-01T00:00:00.000Z", generation: "a".repeat(64) },
};
const profile = {
  username: "Player",
  completed: true,
  avatar: { source: "initials", initials: "PL" },
};
const entry = {
  gameId: GAME_ID,
  finishedAt: "2026-10-01T12:00:00.123456Z",
  players: { white: { kind: "account", username: "Player" }, black: null },
  configuration: {
    mode: "ai_vs_human",
    seats: {
      white: { type: "human" },
      black: { type: "ai", provider: "openai", modelId: "model-a", parameters: {} },
    },
  },
  state: "aborted",
  result: "*",
  terminationReason: "aborted",
};
const cursor = entry.finishedAt + "_" + GAME_ID;
const nextPath = "/games/history?" + new URLSearchParams({ limit: "20", cursor }).toString();
afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
});
function visit() {
  return renderApp(
    { apiBaseUrl: "http://localhost:3001", sandboxEnabled: false },
    { initialEntries: ["/history"] },
  );
}

describe("private history presentation", () => {
  it("keeps the full game reference available through disclosure and deletion confirmation", async () => {
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(session),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/history?limit=20": () => jsonResponse({ games: [entry], nextCursor: null }),
    });
    vi.stubGlobal("fetch", http.fetch);
    visit();
    const list = await screen.findByRole("list", { name: "Finished games" });
    const reference = within(list).getByText(GAME_ID, { exact: false });
    expect(reference).not.toBeVisible();
    await userEvent.click(within(list).getByText("Game reference", { exact: true }));
    expect(reference).toBeVisible();
    const remove = within(list).getByRole("button", { name: /Delete game/ });
    expect(remove).toHaveAccessibleName(new RegExp(GAME_ID));
    await userEvent.click(remove);
    const dialog = screen.getByRole("dialog", { name: "Delete this game?" });
    expect(within(dialog).getByText(GAME_ID, { exact: false })).toBeVisible();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(remove).toHaveFocus();
    expect(reference).toBeVisible();
    http.assertNoUnexpectedRequests();
  });

  it.each([
    [{ kind: "account", username: "Opponent" }, "Opponent"],
    [{ kind: "guest" }, "Guest player"],
    [{ kind: "deleted" }, "Deleted player"],
  ])(
    "renders server-projected human identities and explains shared deletion: %j",
    async (black, label) => {
      const room = {
        ...entry,
        configuration: {
          mode: "human_vs_human",
          seats: { white: { type: "human" }, black: { type: "human" } },
        },
        players: { white: { kind: "account", username: "WhitePlayer" }, black },
      };
      const http = createHttpMock({
        "GET /api/auth/get-session": () => jsonResponse(session),
        "GET /profile": () => jsonResponse(profile),
        "GET /games/history?limit=20": () => jsonResponse({ games: [room], nextCursor: null }),
      });
      vi.stubGlobal("fetch", http.fetch);
      visit();
      const list = await screen.findByRole("list", { name: "Finished games" });
      expect(await within(list).findByText("WhitePlayer")).toBeVisible();
      expect(within(list).getByText(label)).toBeVisible();
      await userEvent.click(within(list).getByRole("button", { name: /Delete game/ }));
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByText(/other participant keeps/i)).toBeVisible();
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
      http.assertNoUnexpectedRequests();
    },
  );
  it("supersedes a slow cursor read when the current History link reloads the newest page", async () => {
    const pending = Promise.withResolvers<Response>();
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(session),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/history?limit=20": () => jsonResponse({ games: [entry], nextCursor: cursor }),
      [`GET ${nextPath}`]: () => pending.promise,
    });
    vi.stubGlobal("fetch", http.fetch);
    const { router } = visit();
    await screen.findByText("Page 1, 1 game");
    await userEvent.click(screen.getByRole("button", { name: "Older games" }));
    await vi.waitFor(() =>
      expect(
        http.fetch.mock.calls.filter(([url]) => requestPath(url) === "/games/history"),
      ).toHaveLength(2),
    );
    await userEvent.click(screen.getByRole("link", { name: "History" }));
    await vi.waitFor(() => expect(router.state.navigation.state).toBe("idle"));
    await act(async () => {
      pending.resolve(
        jsonResponse({ games: [{ ...entry, gameId: OTHER_GAME_ID }], nextCursor: null }),
      );
    });
    expect(screen.getByText("Page 1, 1 game")).toBeVisible();
    expect(screen.getByRole("link", { name: /Open replay/ })).toHaveAttribute(
      "href",
      "/games/" + GAME_ID,
    );
    expect(screen.getByRole("button", { name: "Older games" })).toHaveAttribute(
      "aria-disabled",
      "false",
    );
    http.assertNoUnexpectedRequests();
  });

  it("uses one initial route read, keeps pagination out of the address, and re-enters on the newest page", async () => {
    const pending = Promise.withResolvers<Response>();
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(session),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/history?limit=20": () => jsonResponse({ games: [entry], nextCursor: cursor }),
      [`GET ${nextPath}`]: () => pending.promise,
    });
    vi.stubGlobal("fetch", http.fetch);
    const { router } = visit();
    await screen.findByRole("link", { name: /Open replay/ });
    expect(
      http.fetch.mock.calls.filter(([url]) => requestPath(url) === "/games/history"),
    ).toHaveLength(1);
    expect(router.state.loaderData.history).toMatchObject({ data: { page: { games: [entry] } } });
    await userEvent.click(screen.getByRole("button", { name: "Older games" }));
    const refresh = screen.getByRole("button", { name: "Refresh history" });
    refresh.focus();
    await act(async () => {
      pending.resolve(
        jsonResponse({ games: [{ ...entry, gameId: OTHER_GAME_ID }], nextCursor: null }),
      );
    });
    await screen.findByText("Page 2, 1 game");
    expect(refresh).toHaveFocus();
    expect(router.state.location.pathname + router.state.location.search).toBe("/history");
    await act(async () => {
      await router.navigate("/not-found");
    });
    await act(async () => {
      await router.navigate(-1);
    });
    await screen.findByText("Page 1, 1 game");
    expect(screen.getByRole("link", { name: /Open replay/ })).toHaveAttribute(
      "href",
      "/games/" + GAME_ID,
    );
    http.assertNoUnexpectedRequests();
  });

  it("clears the loader cache before a confirmed deletion refresh completes", async () => {
    let removed = false;
    const pending = Promise.withResolvers<Response>();
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(session),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/history?limit=20": () =>
        removed ? pending.promise : jsonResponse({ games: [entry], nextCursor: null }),
      [`POST /games/${GAME_ID}/delete`]: () => {
        removed = true;
        return jsonResponse({ status: "deleted" });
      },
    });
    vi.stubGlobal("fetch", http.fetch);
    const { router } = visit();
    await userEvent.click(await screen.findByRole("button", { name: /Delete game ·/ }));
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Delete game" }),
    );
    await screen.findByText("Game deleted.");
    expect(router.state.loaderData.history).toMatchObject({ data: { page: null } });
    expect(screen.queryByRole("link", { name: /Open replay/ })).not.toBeInTheDocument();
    await act(async () => {
      pending.resolve(jsonResponse({}));
    });
    await screen.findByText("Game history could not be loaded. Try again.");
    expect(screen.queryByRole("link", { name: /Open replay/ })).not.toBeInTheDocument();
    http.assertNoUnexpectedRequests();
  });
  it("confirms one game separately, initially focuses Cancel, and prevents duplicate deletion", async () => {
    let removed = false;
    const pending = Promise.withResolvers<Response>();
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(session),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/history?limit=20": () =>
        jsonResponse({ games: removed ? [] : [entry], nextCursor: null }),
      [`POST /games/${GAME_ID}/delete`]: () => pending.promise,
    });
    vi.stubGlobal("fetch", http.fetch);
    visit();
    const trigger = await screen.findByRole("button", { name: /Delete game ·/ });
    const heading = screen.getByRole("heading", { name: "Finished games" });
    const announcement = document.getElementById(heading.getAttribute("aria-describedby") ?? "");
    expect(announcement).toHaveAttribute("role", "status");
    expect(announcement).toBeEmptyDOMElement();
    await userEvent.click(trigger);
    let dialog = screen.getByRole("dialog", { name: "Delete this game?" });
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(
      within(dialog).getByText(/moves, players, commentary, invocation attempts/),
    ).toBeVisible();
    await userEvent.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
    expect(http.fetch.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(
      0,
    );
    await userEvent.click(trigger);
    dialog = screen.getByRole("dialog");
    await userEvent.dblClick(within(dialog).getByRole("button", { name: "Delete game" }));
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Please wait…" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.keyboard("{Escape}");
    expect(dialog).toBeVisible();
    const writes = http.fetch.mock.calls.filter(([, options]) => options?.method === "POST");
    expect(writes).toHaveLength(1);
    expect(writes[0]?.[1]?.body).toBe(JSON.stringify({ gameId: GAME_ID, confirm: true }));
    expect(writes[0]?.[1]?.headers).toMatchObject({ "x-neurochess-expected-account": GAME_ID });
    await act(async () => {
      removed = true;
      pending.resolve(jsonResponse({ status: "deleted" }));
    });
    await screen.findByText(/No completed or aborted games yet/);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Finished games" })).toHaveFocus();
    expect(screen.getByText("Game deleted.")).toBeVisible();
    expect(announcement).toHaveTextContent("Game deleted.");
    expect(heading).toHaveAccessibleDescription("Game deleted.");
    http.assertNoUnexpectedRequests();
  });

  it("distinguishes games with identical dates and results in Delete controls and confirmations", async () => {
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(session),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/history?limit=20": () =>
        jsonResponse({ games: [entry, { ...entry, gameId: OTHER_GAME_ID }], nextCursor: null }),
    });
    vi.stubGlobal("fetch", http.fetch);
    visit();
    const buttons = await screen.findAllByRole("button", { name: /Delete game ·/ });
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).not.toHaveAccessibleName(buttons[1]!.getAttribute("aria-label")!);
    expect(buttons[0]).toHaveAccessibleName(new RegExp(GAME_ID));
    expect(buttons[1]).toHaveAccessibleName(new RegExp(OTHER_GAME_ID));
    await userEvent.click(buttons[1]!);
    const dialog = screen.getByRole("dialog", { name: "Delete this game?" });
    expect(within(dialog).getByText(OTHER_GAME_ID, { exact: false })).toBeVisible();
    expect(within(dialog).getByText("Player", { exact: true })).toBeVisible();
    expect(within(dialog).getByText(/model-a/)).toBeVisible();
    expect(within(dialog).queryByText(GAME_ID, { exact: false })).not.toBeInTheDocument();
    http.assertNoUnexpectedRequests();
  });

  it("describes a server rejection separately from an uncertain deletion", async () => {
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(session),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/history?limit=20": () => jsonResponse({ games: [entry], nextCursor: null }),
      [`POST /games/${GAME_ID}/delete`]: () =>
        jsonResponse({ code: "FORBIDDEN", message: "Not allowed", requestId: "rejected" }, 403),
    });
    vi.stubGlobal("fetch", http.fetch);
    visit();
    await userEvent.click(await screen.findByRole("button", { name: /Delete game ·/ }));
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Delete game" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Deletion was rejected");
    expect(screen.getByRole("alert")).not.toHaveTextContent("could not be confirmed");
    expect(screen.getByRole("link", { name: /Open replay/ })).toBeVisible();
    http.assertNoUnexpectedRequests();
  });

  it("keeps rows on an unconfirmed delete and permits explicit retry without claiming they were preserved", async () => {
    let tries = 0;
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(session),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/history?limit=20": () =>
        jsonResponse({ games: tries < 2 ? [entry] : [], nextCursor: null }),
      [`POST /games/${GAME_ID}/delete`]: () => {
        if (++tries === 1) throw new TypeError("uncertain acknowledgement");
        return jsonResponse({ status: "deleted" });
      },
    });
    vi.stubGlobal("fetch", http.fetch);
    visit();
    await userEvent.click(await screen.findByRole("button", { name: /Delete game ·/ }));
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Delete game" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Deletion could not be confirmed");
    expect(screen.getByRole("link", { name: /Open replay/ })).toBeVisible();
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Delete game" }),
    );
    await screen.findByText(/No completed or aborted games yet/);
    expect(tries).toBe(2);
    http.assertNoUnexpectedRequests();
  });

  it("clears all pages with a distinct confirmation and never restores deleted rows after a refresh failure", async () => {
    let cleared = false;
    let refreshFails = true;
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(session),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/history?limit=20": () => {
        if (cleared && refreshFails) {
          refreshFails = false;
          throw new TypeError("offline");
        }
        return jsonResponse({ games: cleared ? [] : [entry], nextCursor: cleared ? null : cursor });
      },
      [`GET ${nextPath}`]: () =>
        jsonResponse({ games: [{ ...entry, gameId: OTHER_GAME_ID }], nextCursor: null }),
      "POST /games/history/clear": () => {
        cleared = true;
        return jsonResponse({ status: "deleted" });
      },
    });
    vi.stubGlobal("fetch", http.fetch);
    visit();
    await screen.findByRole("link", { name: /Open replay/ });
    await userEvent.click(screen.getByRole("button", { name: "Older games" }));
    await screen.findByText("Page 2, 1 game");
    await userEvent.click(screen.getByRole("button", { name: "Clear history" }));
    const dialog = screen.getByRole("dialog", { name: "Clear all finished games?" });
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(within(dialog).getByText(/every page/)).toBeVisible();
    expect(dialog).toHaveTextContent(
      /your username remains visible to them until you delete your account/i,
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Clear history" }));
    await screen.findByRole("alert");
    expect(screen.getByText("Finished game history cleared.")).toBeVisible();
    expect(screen.queryByRole("link", { name: /Open replay/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Your games are still saved/)).not.toBeInTheDocument();
    expect(
      http.fetch.mock.calls.filter(([url]) => requestPath(url) === "/games/history"),
    ).toHaveLength(3);
    await userEvent.click(screen.getByRole("button", { name: "Retry history" }));
    await screen.findByText(/No completed or aborted games yet/);
    expect(screen.getByText("Page 1, 0 games")).toBeVisible();
    http.assertNoUnexpectedRequests();
  });

  it("retains the cursor stack when refreshing the newest page fails from an older page", async () => {
    let fail = false;
    const thirdCursor = "2026-09-01T12:00:00.000001Z_" + OTHER_GAME_ID;
    const thirdPath =
      "/games/history?" + new URLSearchParams({ limit: "20", cursor: thirdCursor }).toString();
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(session),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/history?limit=20": () => {
        if (fail) throw new TypeError("offline");
        return jsonResponse({ games: [entry], nextCursor: cursor });
      },
      [`GET ${nextPath}`]: () =>
        jsonResponse({ games: [{ ...entry, gameId: OTHER_GAME_ID }], nextCursor: thirdCursor }),
      [`GET ${thirdPath}`]: () => jsonResponse({ games: [], nextCursor: null }),
    });
    vi.stubGlobal("fetch", http.fetch);
    visit();
    await screen.findByText("Page 1, 1 game");
    await userEvent.click(screen.getByRole("button", { name: "Older games" }));
    await screen.findByText("Page 2, 1 game");
    fail = true;
    await userEvent.click(screen.getByRole("button", { name: "Refresh history" }));
    await screen.findByRole("alert");
    expect(screen.getByText("Page 2, 1 game")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Older games" }));
    await screen.findByText("Page 3, 0 games");
    await userEvent.click(screen.getByRole("button", { name: "Newer games" }));
    await screen.findByText("Page 2, 1 game");
    expect(screen.getByRole("link", { name: /Open replay/ })).toHaveAttribute(
      "href",
      "/games/" + OTHER_GAME_ID,
    );
    http.assertNoUnexpectedRequests();
  });

  it.each(["account switch", "pagehide"])(
    "clears loader and pagination caches during %s, including a late read",
    async (boundary) => {
      let current = session;
      const delayed = Promise.withResolvers<Response>();
      let reads = 0;
      const http = createHttpMock({
        "GET /api/auth/get-session": () => jsonResponse(current),
        "GET /profile": () => jsonResponse(profile),
        "GET /games/history?limit=20": () => {
          if (++reads === 2) return delayed.promise;
          return jsonResponse(
            reads === 1 ? { games: [entry], nextCursor: cursor } : { games: [], nextCursor: null },
          );
        },
        [`GET ${nextPath}`]: () =>
          jsonResponse({ games: [{ ...entry, gameId: OTHER_GAME_ID }], nextCursor: null }),
      });
      vi.stubGlobal("fetch", http.fetch);
      const { router } = visit();
      const issued: unknown[] = [];
      router.subscribe((state) => {
        for (const result of Object.values(state.loaderData)) issued.push(result);
        for (const fetcher of state.fetchers.values()) if (fetcher.data) issued.push(fetcher.data);
      });
      await screen.findByText("Page 1, 1 game");
      await userEvent.click(screen.getByRole("button", { name: "Older games" }));
      await screen.findByText("Page 2, 1 game");
      expect(JSON.stringify(issued)).toContain(OTHER_GAME_ID);
      await userEvent.click(screen.getByRole("button", { name: "Newer games" }));
      await vi.waitFor(() => expect(reads).toBe(2));
      await act(async () => {
        if (boundary === "account switch") {
          current = { ...session, user: { ...session.user, id: OTHER_GAME_ID } };
          fireEvent(window, new Event("focus"));
        } else fireEvent(window, new Event("pagehide"));
      });
      expect(screen.queryByRole("link", { name: /Open replay/ })).not.toBeInTheDocument();
      expect(JSON.stringify(issued)).not.toContain("model-a");
      await act(async () => {
        delayed.resolve(jsonResponse({ games: [entry], nextCursor: cursor }));
        if (boundary === "pagehide") fireEvent(window, new Event("pageshow"));
      });
      await screen.findByText(/No completed or aborted games yet/);
      expect(JSON.stringify(issued)).not.toContain("model-a");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      http.assertNoUnexpectedRequests();
    },
  );
  it("explains guest history and returns sign-in to history without making game requests", async () => {
    const http = createHttpMock({ "GET /api/auth/get-session": () => jsonResponse(null) });
    vi.stubGlobal("fetch", http.fetch);
    visit();
    await screen.findByRole("heading", { name: "Private game history" });
    expect(screen.getByText(/Guest games stay separate/)).toBeVisible();
    expect(
      screen
        .getAllByRole("link", { name: "Sign in" })
        .every((link) => link.getAttribute("href") === "/auth/sign-in?returnTo=%2Fhistory"),
    ).toBe(true);
    http.assertNoUnexpectedRequests();
  });
  it("shows terminal state, players and replay links, and retries a failed next page without losing the current one", async () => {
    let failed = true;
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(session),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/history?limit=20": () => jsonResponse({ games: [entry], nextCursor: cursor }),
      [`GET ${nextPath}`]: () => {
        if (failed) {
          failed = false;
          throw new TypeError("offline");
        }
        return jsonResponse({
          games: [
            {
              ...entry,
              gameId: OTHER_GAME_ID,
              state: "completed",
              result: "1-0",
              terminationReason: "human_resignation",
            },
          ],
          nextCursor: null,
        });
      },
    });
    vi.stubGlobal("fetch", http.fetch);
    visit();
    const replay = await screen.findByRole("link", { name: /Open replay/ });
    expect(replay).toHaveAttribute("href", "/games/" + GAME_ID);
    expect(screen.getByText("Aborted", { exact: true })).toBeVisible();
    expect(screen.getByText("Player", { selector: "dd" })).toBeVisible();
    expect(screen.getByText(/model-a/)).toBeVisible();
    const older = screen.getByRole("button", { name: "Older games" });
    const heading = screen.getByRole("heading", { name: "Finished games" });
    expect(heading).not.toHaveFocus();
    await userEvent.click(older);
    await screen.findByRole("alert");
    expect(older).toHaveFocus();
    expect(screen.queryByText("Page 2, 1 game")).not.toBeInTheDocument();
    expect(replay).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Retry history" }));
    await screen.findByText("Completed", { exact: true });
    expect(heading).toHaveFocus();
    expect(screen.getByText("Page 2, 1 game")).toHaveAttribute("role", "status");
    expect(screen.getByRole("link", { name: /Open replay/ })).toHaveAttribute(
      "href",
      "/games/" + OTHER_GAME_ID,
    );
    expect(screen.getByRole("button", { name: "Older games" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.click(screen.getByRole("button", { name: "Newer games" }));
    await screen.findByText("Aborted", { exact: true });
    http.assertNoUnexpectedRequests();
  });
  it("shows an empty state and clears private rows across account changes, including a late old-account response", async () => {
    let current = session;
    const delayed = Promise.withResolvers<Response>();
    let reads = 0;
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(current),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/history?limit=20": () =>
        ++reads === 1 ? delayed.promise : jsonResponse({ games: [], nextCursor: null }),
    });
    vi.stubGlobal("fetch", http.fetch);
    visit();
    await vi.waitFor(() => expect(reads).toBe(1));
    current = { ...session, user: { ...session.user, id: OTHER_GAME_ID } };
    await act(async () => {
      fireEvent(window, new Event("focus"));
    });
    await screen.findByText(/No completed or aborted games yet/);
    await act(async () => {
      delayed.resolve(jsonResponse({ games: [entry], nextCursor: null }));
    });
    expect(screen.queryByRole("link", { name: /Open replay/ })).not.toBeInTheDocument();
    http.assertNoUnexpectedRequests();
  });
});
