import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { GAME_ID } from "../test/fixtures";
import { renderLocalized } from "../test/render";
import { INVITATION, REPLACEMENT_INVITATION } from "../test/rooms";

import { RoomEntryMemory } from "./entry-memory";
import { RoomEntryScreen } from "./room-entry-screen";

describe("room entry screens", () => {
  it.each(["guest", "account"] as const)(
    "shows the return link for %s access to an unfinished public game",
    (access) => {
      renderLocalized(
        <RoomEntryScreen
          mode="setup"
          access={access}
          existingGameId={GAME_ID}
          memory={new RoomEntryMemory(null)}
          onSubmit={vi.fn()}
        />,
      );
      expect(
        screen.getByRole("heading", { level: 1, name: "Your game is in progress" }),
      ).toBeVisible();
      expect(screen.getByRole("link", { name: "Return to game" })).toHaveAttribute(
        "href",
        `/games/${GAME_ID}`,
      );
      expect(screen.queryByRole("button", { name: "Create room" })).not.toBeInTheDocument();
    },
  );

  it("keeps the reason Join is disabled when a later invitation check fails", () => {
    const memory = new RoomEntryMemory(INVITATION);
    memory.update({ resolution: "unavailable", issue: "limited" });
    renderLocalized(
      <RoomEntryScreen
        mode="join"
        access="guest"
        existingGameId={null}
        memory={memory}
        onSubmit={vi.fn()}
      />,
    );
    const join = screen.getByRole("button", { name: "Join as guest" });
    expect(join).toHaveAttribute("aria-disabled", "true");
    expect(join).toHaveAccessibleDescription(/invitation is unavailable/i);
    expect(screen.getByRole("alert")).toHaveTextContent(/Too many requests/);
  });

  it("lets an account choose Black and explains its reserved public slot", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    renderLocalized(
      <RoomEntryScreen
        mode="setup"
        access="account"
        existingGameId={null}
        memory={new RoomEntryMemory(null)}
        onSubmit={submit}
      />,
    );
    await user.click(screen.getByRole("radio", { name: "Black" }));
    await user.click(screen.getByRole("button", { name: "Create room" }));
    expect(submit).toHaveBeenCalledWith("create", { ownerColor: "black" });
    expect(screen.getByText(/waiting room occupies your public game slot/i)).toBeVisible();
  });

  it("guides guests to sign in for creation while retaining a separate invitation path", () => {
    renderLocalized(
      <RoomEntryScreen
        mode="setup"
        access="guest"
        existingGameId={null}
        memory={new RoomEntryMemory(null)}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Create room" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/auth/sign-in?returnTo=%2Frooms",
    );
    expect(screen.getByRole("link", { name: "Join with an invitation" })).toHaveAttribute(
      "href",
      "/rooms/join",
    );
  });

  it("keeps code input in memory and submits only an explicit join intent", async () => {
    const user = userEvent.setup();
    const memory = new RoomEntryMemory(null);
    const submit = vi.fn();
    renderLocalized(
      <RoomEntryScreen
        mode="join"
        access="guest"
        existingGameId={null}
        memory={memory}
        onSubmit={submit}
      />,
    );
    await user.type(screen.getByRole("textbox", { name: "Invitation link or code" }), INVITATION);
    await user.click(screen.getByRole("button", { name: "Join as guest" }));
    expect(submit).toHaveBeenCalledWith("join", {});
    expect(memory.getSnapshot().input).toBe(INVITATION);
    expect(screen.getByText(/reopen the invitation or paste its code again/i)).toBeVisible();
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  it("describes malformed input at the field and clears the error on edit", async () => {
    const user = userEvent.setup();
    const memory = new RoomEntryMemory("bad code");
    memory.update({ issue: "invalid" });
    renderLocalized(
      <RoomEntryScreen
        mode="join"
        access="guest"
        existingGameId={null}
        memory={memory}
        onSubmit={vi.fn()}
      />,
    );
    const field = screen.getByRole("textbox", { name: "Invitation link or code" });
    expect(field).toBeInvalid();
    expect(field).toHaveAccessibleDescription(/Enter a valid invitation/);
    expect(screen.getByRole("alert")).toHaveTextContent(/Enter a valid invitation/);
    await user.clear(field);
    expect(field).toBeValid();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each(["guest", "account"] as const)(
    "blocks fresh %s joins for the checked code until edited",
    async (access) => {
      const user = userEvent.setup();
      const memory = new RoomEntryMemory(INVITATION);
      memory.update({ resolution: "unavailable" });
      const submit = vi.fn();
      renderLocalized(
        <RoomEntryScreen
          mode="join"
          access={access}
          existingGameId={null}
          memory={memory}
          onSubmit={submit}
        />,
      );
      const field = screen.getByRole("textbox", { name: "Invitation link or code" });
      const join = screen.getByRole("button", { name: /^Join/ });
      expect(join).toHaveAttribute("aria-disabled", "true");
      expect(join).toHaveAccessibleDescription(/invitation is unavailable/i);
      await user.click(join);
      fireEvent.submit(field.closest("form")!);
      expect(submit).not.toHaveBeenCalled();
      await user.clear(field);
      await user.type(field, REPLACEMENT_INVITATION);
      expect(screen.queryByText(/invitation is unavailable/i)).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Check invitation" }));
      expect(submit).toHaveBeenCalledWith("resolve", {});
      await user.click(join);
      expect(submit).toHaveBeenCalledWith("join", {});
    },
  );
});
