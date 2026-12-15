import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GAME_ID, jsonResponse, requestBody, requestPath } from "../test/fixtures";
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
afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("account presentation", () => {
  it.each([false, true])(
    "preserves profile submission state across a skip link (pending: %s)",
    async (pending) => {
      const response = Promise.withResolvers<Response>();
      let requestSignal: AbortSignal | null | undefined;
      const http = createHttpMock({
        "GET /api/auth/get-session": () => jsonResponse(session),
        "GET /profile": () => jsonResponse(profile),
        "POST /profile": (init) => {
          requestSignal = init?.signal;
          return pending ? response.promise : jsonResponse(profile);
        },
      });
      vi.stubGlobal("fetch", http.fetch);
      const { router } = renderApp(
        { apiBaseUrl: "http://localhost:3001", sandboxEnabled: false },
        { initialEntries: ["/auth/sign-in"] },
      );
      await screen.findByLabelText("Email");
      await act(() => router.navigate("/account"));
      await userEvent.click(await screen.findByRole("button", { name: "Save profile" }));
      await waitFor(() => expect(requestSignal).toBeDefined());
      if (!pending) await screen.findByText("Profile saved.");
      await act(() => router.navigate("/account#account-main"));
      expect(requestSignal?.aborted).toBe(false);
      if (pending) await act(async () => response.resolve(jsonResponse(profile)));
      expect(await screen.findByText("Profile saved.")).toBeVisible();
      http.assertNoUnexpectedRequests();
    },
  );

  it("does not move focus on an initially denied account route", async () => {
    const http = createHttpMock({ "GET /api/auth/get-session": () => jsonResponse(null) });
    vi.stubGlobal("fetch", http.fetch);
    renderApp(
      { apiBaseUrl: "http://localhost:3001", sandboxEnabled: false },
      { initialEntries: ["/account"] },
    );
    await screen.findByRole("heading", { name: "Sign in to continue" });
    expect(document.body).toHaveFocus();
    http.assertNoUnexpectedRequests();
  });

  it.each(["sign-out", "expired", "unavailable", "other-tab"])(
    "focuses the access notice after %s removes the current account screen",
    async (reason) => {
      let lost = false;
      const http = createHttpMock({
        "GET /api/auth/get-session": () => {
          if (lost && reason === "unavailable") throw new Error("Connection unavailable");
          return jsonResponse(lost ? null : session);
        },
        "GET /profile": () => jsonResponse(profile),
        "POST /api/auth/sign-out": () => {
          lost = true;
          return jsonResponse({ success: true });
        },
      });
      vi.stubGlobal("fetch", http.fetch);
      renderApp(
        { apiBaseUrl: "http://localhost:3001", sandboxEnabled: false },
        { initialEntries: ["/account"] },
      );
      await screen.findByLabelText("Username");
      const channel = new BroadcastChannel("neurochess.identity");
      try {
        if (reason === "sign-out") {
          await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
        } else {
          await userEvent.click(screen.getByLabelText("Username"));
          lost = true;
          await act(async () => {
            if (reason === "other-tab") channel.postMessage("changed");
            else fireEvent(window, new Event("focus"));
          });
        }
        const heading = await screen.findByRole("heading", {
          name: reason === "unavailable" ? "Account service unavailable" : "Sign in to continue",
        });
        expect(heading).toHaveFocus();
        http.assertNoUnexpectedRequests();
      } finally {
        channel.close();
      }
    },
  );

  it("selects the auth form from the matched route rather than the document pathname", async () => {
    window.history.replaceState(null, "", "/account");
    const http = createHttpMock({ "GET /api/auth/get-session": () => jsonResponse(null) });
    vi.stubGlobal("fetch", http.fetch);
    renderApp(
      { apiBaseUrl: "http://localhost:3001", sandboxEnabled: false },
      { initialEntries: ["/auth/forgot-password"] },
    );
    expect(await screen.findByRole("button", { name: "Request reset link" })).toBeVisible();
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
    http.assertNoUnexpectedRequests();
  });

  it.each(["focus", "profile-changed"])(
    "uses the refreshed username in an untouched form after a %s notification",
    async (notification) => {
      window.history.replaceState(null, "", "/account");
      let current = profile;
      const http = createHttpMock({
        "GET /api/auth/get-session": () => jsonResponse(session),
        "GET /profile": () => jsonResponse(current),
        "POST /profile": () => jsonResponse(current),
      });
      vi.stubGlobal("fetch", http.fetch);
      renderApp({ apiBaseUrl: "http://localhost:3001", sandboxEnabled: false });
      await screen.findByRole("heading", { name: "Your profile" });
      expect(screen.getByLabelText("Username")).toHaveValue("Player");
      current = { ...profile, username: "Renamed" };
      const channel = new BroadcastChannel("neurochess.identity");
      try {
        await act(async () => {
          if (notification === "profile-changed") channel.postMessage(notification);
          else fireEvent(window, new Event("focus"));
        });
        await screen.findByRole("link", { name: /Renamed/ });
        expect(screen.getByLabelText("Username")).toHaveValue("Renamed");
        await userEvent.click(screen.getByRole("button", { name: "Save profile" }));
        await screen.findByText("Profile saved.");
        const saved = http.fetch.mock.calls.find(
          ([url, options]) => requestPath(url) === "/profile" && options?.method === "POST",
        );
        expect(requestBody(saved?.[1])).toBe(JSON.stringify({ username: "Renamed" }));
        http.assertNoUnexpectedRequests();
      } finally {
        channel.close();
      }
    },
  );
  it.each(["focus", "profile-changed"])(
    "preserves and submits a username draft after a %s notification",
    async (notification) => {
      window.history.replaceState(null, "", "/account");
      let current = profile;
      const http = createHttpMock({
        "GET /api/auth/get-session": () => jsonResponse(session),
        "GET /profile": () => jsonResponse(current),
        "POST /profile": () => {
          current = { ...profile, username: "LocalDraft" };
          return jsonResponse(current);
        },
      });
      vi.stubGlobal("fetch", http.fetch);
      renderApp({ apiBaseUrl: "http://localhost:3001", sandboxEnabled: false });
      await screen.findByRole("heading", { name: "Your profile" });
      await userEvent.clear(screen.getByLabelText("Username"));
      await userEvent.type(screen.getByLabelText("Username"), " LocalDraft ");

      current = { ...profile, username: "Renamed" };
      const channel = new BroadcastChannel("neurochess.identity");
      try {
        await act(async () => {
          if (notification === "profile-changed") channel.postMessage(notification);
          else fireEvent(window, new Event("focus"));
        });
        await screen.findByRole("link", { name: /Renamed/ });
        expect(screen.getByLabelText("Username")).toHaveValue(" LocalDraft ");
        expect(screen.getByLabelText("Username")).toHaveFocus();
        await userEvent.click(screen.getByRole("button", { name: "Save profile" }));
        await screen.findByText("Profile saved.");
        const saved = http.fetch.mock.calls.find(
          ([url, options]) => requestPath(url) === "/profile" && options?.method === "POST",
        );
        expect(requestBody(saved?.[1])).toBe(JSON.stringify({ username: "LocalDraft" }));
        expect(screen.getByLabelText("Username")).toHaveValue("LocalDraft");

        current = { ...profile, username: "RenamedAgain" };
        await act(async () => fireEvent(window, new Event("focus")));
        await screen.findByRole("link", { name: /RenamedAgain/ });
        expect(screen.getByLabelText("Username")).toHaveValue("RenamedAgain");
        http.assertNoUnexpectedRequests();
      } finally {
        channel.close();
      }
    },
  );
  it("preserves a username draft when a refresh only changes the avatar", async () => {
    window.history.replaceState(null, "", "/account");
    let removed = false;
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(session),
      "GET /profile": () =>
        jsonResponse({
          ...profile,
          avatar: removed
            ? profile.avatar
            : {
                ...profile.avatar,
                source: "github",
                url: "https://avatars.githubusercontent.com/u/123",
              },
        }),
    });
    vi.stubGlobal("fetch", http.fetch);
    renderApp({ apiBaseUrl: "http://localhost:3001", sandboxEnabled: false });
    await screen.findByRole("button", { name: "Remove avatar" });
    await userEvent.clear(screen.getByLabelText("Username"));
    await userEvent.type(screen.getByLabelText("Username"), "LocalDraft");
    removed = true;
    await act(async () => fireEvent(window, new Event("focus")));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Remove avatar" })).not.toBeInTheDocument(),
    );
    expect(screen.getByLabelText("Username")).toHaveValue("LocalDraft");
    http.assertNoUnexpectedRequests();
  });
  it.each(["failed save", "avatar removal"])(
    "keeps the username draft after %s and a background rename",
    async (action) => {
      window.history.replaceState(null, "", "/account");
      let renamed = false;
      let removed = false;
      const http = createHttpMock({
        "GET /api/auth/get-session": () => jsonResponse(session),
        "GET /profile": () =>
          jsonResponse({
            ...profile,
            username: renamed ? "Renamed" : "Player",
            avatar: removed
              ? profile.avatar
              : {
                  ...profile.avatar,
                  source: "github",
                  url: "https://avatars.githubusercontent.com/u/123",
                },
          }),
        "POST /profile": () => {
          if (action === "failed save") {
            return jsonResponse(
              { code: "PROFILE_USERNAME_TAKEN", message: "conflict", requestId: "test" },
              409,
            );
          }
          removed = true;
          return jsonResponse(profile);
        },
      });
      vi.stubGlobal("fetch", http.fetch);
      renderApp({ apiBaseUrl: "http://localhost:3001", sandboxEnabled: false });
      await screen.findByRole("heading", { name: "Your profile" });
      await userEvent.clear(screen.getByLabelText("Username"));
      await userEvent.type(screen.getByLabelText("Username"), "LocalDraft");
      await userEvent.click(
        screen.getByRole("button", {
          name: action === "failed save" ? "Save profile" : "Remove avatar",
        }),
      );
      if (action === "failed save") await screen.findByRole("alert");
      else await screen.findByText("Profile saved.");

      renamed = true;
      await act(async () => fireEvent(window, new Event("focus")));
      await screen.findByRole("link", { name: /Renamed/ });
      expect(screen.getByLabelText("Username")).toHaveValue("LocalDraft");
      http.assertNoUnexpectedRequests();
    },
  );
  it("discards the username draft when the account changes", async () => {
    window.history.replaceState(null, "", "/account");
    let switched = false;
    const http = createHttpMock({
      "GET /api/auth/get-session": () =>
        jsonResponse(
          switched
            ? { ...session, user: { ...session.user, id: "20000000-0000-4000-8000-000000000002" } }
            : session,
        ),
      "GET /profile": () =>
        jsonResponse(switched ? { ...profile, username: "OtherPlayer" } : profile),
    });
    vi.stubGlobal("fetch", http.fetch);
    renderApp({ apiBaseUrl: "http://localhost:3001", sandboxEnabled: false });
    await screen.findByRole("heading", { name: "Your profile" });
    await userEvent.clear(screen.getByLabelText("Username"));
    await userEvent.type(screen.getByLabelText("Username"), "LocalDraft");

    switched = true;
    await act(async () => fireEvent(window, new Event("focus")));
    await screen.findByRole("link", { name: /OtherPlayer/ });
    expect(screen.getByLabelText("Username")).toHaveValue("OtherPlayer");
    http.assertNoUnexpectedRequests();
  });
  it("accepts a fresh form submission after BFCache restore without retaining the previous password", async () => {
    window.history.replaceState(null, "", "/auth/sign-up");
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(null),
      "POST /api/auth/sign-up/email": () =>
        jsonResponse({ status: "accepted", message: "receipt" }),
    });
    vi.stubGlobal("fetch", http.fetch);
    renderApp({ apiBaseUrl: "http://localhost:3001", sandboxEnabled: false });
    await userEvent.type(
      await screen.findByLabelText("Password", { exact: true }),
      "old-password-canary",
    );
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(screen.getByLabelText("Password", { exact: true })).toHaveValue("");
    await userEvent.type(screen.getByLabelText("Email"), "player@example.com");
    await userEvent.type(
      screen.getByLabelText("Password", { exact: true }),
      "new-password-fixture",
    );
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    await screen.findByText(/Request received/);
    http.assertNoUnexpectedRequests();
  });
  it("keeps sign-out failures visible so the user can explicitly retry", async () => {
    window.history.replaceState(null, "", "/");
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(session),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/unfinished": () => jsonResponse({ game: null }),
      "GET /credentials": () => jsonResponse({ credentials: [] }),
      "POST /api/auth/sign-out": () =>
        jsonResponse(
          { code: "AUTH_UNAVAILABLE", message: "unsafe-canary", requestId: "test" },
          503,
        ),
    });
    vi.stubGlobal("fetch", http.fetch);
    renderApp({ apiBaseUrl: "http://localhost:3001", sandboxEnabled: false });
    await screen.findByRole("heading", { name: "Set up a game" });
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await waitFor(() =>
      expect(http.fetch.mock.calls.some(([url]) => requestPath(url) === "/api/auth/sign-out")).toBe(
        true,
      ),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not complete/);
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    http.assertNoUnexpectedRequests();
  });
  it("accepts pasted passwords, acknowledges registration generically and explains guest separation", async () => {
    window.history.replaceState(null, "", "/auth/sign-up");
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(null),
      "POST /api/auth/sign-up/email": () =>
        jsonResponse({ status: "accepted", message: "untrusted-canary" }),
    });
    vi.stubGlobal("fetch", http.fetch);
    renderApp({ apiBaseUrl: "http://localhost:3001", sandboxEnabled: false });
    await screen.findByRole("heading", { name: "Create an account" });
    expect(screen.getByText(/Guest games stay with this guest session/)).toHaveTextContent(
      "Signing in stops AI play in this tab and clears its keys. If you return to an unfinished AI game, it opens paused. Resume when you’re ready.",
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Email"), "player@example.com");
    await user.click(screen.getByLabelText("Password", { exact: true }));
    await user.paste("a pasted password 🌙");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(screen.getByLabelText("Password", { exact: true })).toHaveAttribute("type", "text");
    expect(screen.getByLabelText("Password", { exact: true })).toHaveAttribute(
      "autocomplete",
      "new-password",
    );
    await user.click(screen.getByRole("button", { name: "Create account" }));
    await screen.findByText(/Request received/);
    expect(screen.getByLabelText("Password", { exact: true })).toHaveValue("");
    expect(screen.getByLabelText("Password", { exact: true })).toHaveAttribute("type", "password");
    expect(screen.getByRole("button", { name: "Show password" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(document.body).not.toHaveTextContent("untrusted-canary");
    http.assertNoUnexpectedRequests();
  });
  it("requires username onboarding before account setup and handles duplicate names safely", async () => {
    window.history.replaceState(null, "", "/");
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(session),
      "GET /profile": () =>
        jsonResponse({
          ...profile,
          username: null,
          completed: false,
          avatar: { source: "initials", initials: "?" },
        }),
      "POST /profile/onboarding": () =>
        jsonResponse(
          { code: "PROFILE_USERNAME_TAKEN", message: "unsafe-response", requestId: "test" },
          409,
        ),
    });
    vi.stubGlobal("fetch", http.fetch);
    renderApp({ apiBaseUrl: "http://localhost:3001", sandboxEnabled: false });
    await screen.findByRole("heading", { name: "Choose your username" });
    await userEvent.type(screen.getByLabelText("Username"), "Player");
    await userEvent.click(screen.getByRole("button", { name: "Finish profile" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("alert")).toHaveTextContent(/already in use/);
    expect(http.fetch.mock.calls.some(([url]) => requestPath(url).startsWith("/games"))).toBe(
      false,
    );
    http.assertNoUnexpectedRequests();
  });
  it("keeps Arena keys on renewal and clears them on another sign-in to the same account", async () => {
    let current = session;
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(current),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/unfinished": () => jsonResponse({ game: null }),
      "GET /credentials": () => jsonResponse({ credentials: [] }),
    });
    vi.stubGlobal("fetch", http.fetch);
    renderApp(
      { apiBaseUrl: "http://localhost:3001", sandboxEnabled: false },
      { initialEntries: ["/"] },
    );
    const key = (await screen.findAllByLabelText("API key", { exact: true }))[0]!;
    await userEvent.type(key, "page-only-canary");
    current = {
      ...session,
      session: { ...session.session, expiresAt: "2027-10-02T00:00:00.000Z" },
    };
    await act(async () => fireEvent(window, new Event("focus")));
    expect(screen.getAllByLabelText("API key", { exact: true })[0]).toHaveValue("page-only-canary");
    current = { ...session, session: { ...current.session, generation: "b".repeat(64) } };
    await act(async () => fireEvent(window, new Event("focus")));
    expect((await screen.findAllByLabelText("API key", { exact: true }))[0]).toHaveValue("");
    http.assertNoUnexpectedRequests();
  });
  it("removes account UI and keys after another tab changes the session, fencing a delayed discovery", async () => {
    window.history.replaceState(null, "", "/");
    let current: typeof session | null = session;
    const http = createHttpMock({
      "GET /api/auth/get-session": () => jsonResponse(current),
      "GET /profile": () => jsonResponse(profile),
      "GET /games/unfinished": () => jsonResponse({ game: null }),
      "GET /credentials": () => jsonResponse({ credentials: [] }),
    });
    vi.stubGlobal("fetch", http.fetch);
    renderApp({ apiBaseUrl: "http://localhost:3001", sandboxEnabled: false });
    await screen.findByRole("heading", { name: "Set up a game" });
    expect(screen.getByRole("link", { name: /Player/ })).toBeInTheDocument();
    current = null;
    await act(async () => fireEvent(window, new Event("focus")));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Set up a game" })).not.toBeInTheDocument(),
    );
    await screen.findByRole("heading", { name: "Sign in to continue" });
    expect(screen.queryByText("Player")).not.toBeInTheDocument();
    expect(http.fetch.mock.calls.some(([url]) => requestPath(url) === "/guest-session")).toBe(
      false,
    );
    http.assertNoUnexpectedRequests();
  });
});
