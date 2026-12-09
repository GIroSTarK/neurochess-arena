import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { standardPositionPreview } from "../position/preview";
import { renderRouteScreen } from "../test/render";

import { ArenaReferenceScreen } from "./arena-reference-screen";
import { createReferenceGame } from "./scenarios";

describe("shared arena reference scenarios", () => {
  it.each([
    { id: "humanHuman", human: "White", models: 0, pause: false, orientation: "white" },
    { id: "aiHuman", human: "White", models: 1, pause: true, orientation: "white" },
    { id: "humanAi", human: "Black", models: 1, pause: true, orientation: "black" },
    { id: "aiAi", human: null, models: 2, pause: true, orientation: "white" },
    { id: "identical", human: null, models: 2, pause: true, orientation: "white" },
  ])("reuses the live arena and replay for $id with only supplied actions", async (scenario) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    renderRouteScreen(<ArenaReferenceScreen />);
    await user.selectOptions(screen.getByRole("combobox", { name: "Test scenario" }), scenario.id);
    const board = screen.getByRole("grid", { name: "Chessboard" });
    expect(screen.getByRole("region", { name: "Test data" })).toBeVisible();
    expect(board).toHaveAttribute("aria-readonly", "true");
    expect(board).toHaveAttribute("data-fen", createReferenceGame(false).snapshot().fen);
    expect(board).toHaveAttribute("data-orientation", scenario.orientation);
    expect(within(board).getAllByRole("gridcell")).toHaveLength(64);
    expect(screen.queryByRole("button", { name: "Pause" }) !== null).toBe(scenario.pause);
    const resignations = screen.queryAllByRole("button", { name: /^Resign / });
    expect(resignations).toHaveLength(scenario.human ? 1 : 0);
    if (scenario.human) expect(resignations[0]).toHaveTextContent("Resign " + scenario.human);
    const preview = screen.queryByRole("region", { name: "Move commentary" });
    if (scenario.models > 0) {
      expect(preview).toHaveTextContent("White · 2. g4");
      expect(preview).toHaveTextContent(
        scenario.human === "White"
          ? "Human move · no model invocation."
          : "Gains space on the kingside.",
      );
      expect(screen.getByRole("tab", { name: "Moves" })).toHaveAttribute("aria-selected", "true");
      await user.click(within(preview!).getByRole("button", { name: "More commentary" }));
      expect(screen.getByRole("tab", { name: "Commentary" })).toHaveFocus();
    } else {
      expect(preview).toBeNull();
    }
    expect(screen.queryAllByRole("group", { name: /^(White|Black) commentary$/ })).toHaveLength(
      scenario.models,
    );
    expect(screen.queryAllByRole("group", { name: /^(White|Black) telemetry$/ })).toHaveLength(
      scenario.models,
    );
    expect(screen.queryByRole("tablist") !== null).toBe(scenario.models > 0);
    if (scenario.models > 0) await user.click(screen.getByRole("tab", { name: "Moves" }));
    for (const color of ["White", "Black"]) {
      expect(screen.getByLabelText(`${color} player`)).toBeVisible();
    }
    if (scenario.id === "identical") {
      for (const color of ["White", "Black"]) {
        expect(
          within(screen.getByLabelText(`${color} player`)).getByText(
            /^Model-A-Experimental-LongContext/,
          ),
        ).toBeVisible();
      }
    }
    await user.selectOptions(screen.getByRole("combobox", { name: "Reference state" }), "replay");
    expect(screen.getByRole("heading", { name: "Black wins by checkmate" })).toBeVisible();
    expect(screen.queryByRole("group", { name: "Game controls" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "First" }));
    expect(screen.getByRole("grid")).toHaveAttribute("data-fen", standardPositionPreview.fen);
    expect(screen.getByText("Ply 0 of 4")).toBeVisible();
    if (scenario.models > 0) {
      expect(screen.getByRole("region", { name: "Move commentary" })).toHaveTextContent(
        "Initial position · no move selected.",
      );
      expect(screen.queryByText("No commentary provided")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("group", { name: /telemetry$/, hidden: true }),
      ).not.toBeInTheDocument();
    }
    await user.click(screen.getByRole("button", { name: "View ply 2: e5" }));
    expect(screen.getByText("Ply 2 of 4")).toBeVisible();
    if (scenario.models > 0) {
      const preview = screen.getByRole("region", { name: "Move commentary" });
      expect(preview).toHaveTextContent("Black · 1. e5");
      expect(preview).toHaveTextContent(
        scenario.human === "Black" ? "Human move · no model invocation." : "No commentary provided",
      );
    }
    if (scenario.models > 0 && scenario.id !== "humanAi") {
      expect(screen.getAllByText("No commentary provided").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Unavailable").length).toBeGreaterThan(0);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("explains local replay and aborts only the fixture after confirmation", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    renderRouteScreen(<ArenaReferenceScreen />);
    const abort = screen.getByRole("button", { name: "Abort game" });
    await user.click(abort);
    const dialog = screen.getByRole("dialog", { name: "Stop this game?" });
    expect(dialog).toHaveAccessibleDescription(
      "This stops the local fixture without awarding a win or loss. Replay is available on this page; reloading or changing the scenario or reference state resets it.",
    );
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    await user.click(cancel);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(abort).toHaveFocus();
    expect(screen.queryByRole("region", { name: "Replay" })).not.toBeInTheDocument();
    await user.click(abort);
    await user.click(screen.getByRole("button", { name: "Stop game" }));
    expect(screen.getByRole("heading", { name: "Game stopped" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Replay" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "First" }));
    expect(screen.getByRole("grid")).toHaveAttribute("data-fen", standardPositionPreview.fen);
    expect(screen.queryByRole("button", { name: "Copy PGN" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Download PGN" })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Test scenario"), "aiHuman");
    expect(screen.getByRole("button", { name: "Abort game" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Replay" })).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps replay details on the selected move and retains the chosen inspector", async () => {
    const user = userEvent.setup();
    renderRouteScreen(<ArenaReferenceScreen />);
    await user.selectOptions(screen.getByLabelText("Test scenario"), "aiAi");
    await user.selectOptions(screen.getByLabelText("Reference state"), "replay");
    expect(screen.getByRole("tab", { name: "Moves" })).toHaveAttribute("aria-selected", "true");
    await user.click(screen.getByRole("tab", { name: "Commentary" }));
    expect(screen.getAllByRole("group", { name: /^(White|Black) commentary$/ })).toHaveLength(1);
    expect(screen.getByRole("group", { name: "Black commentary" })).toHaveTextContent("Qh4#");
    await user.click(screen.getByRole("button", { name: "Previous" }));
    expect(screen.getByRole("tab", { name: "Commentary" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("group", { name: "White commentary" })).toHaveTextContent("g4");
    expect(screen.queryByRole("group", { name: "Black commentary" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "First" }));
    expect(
      within(screen.getByRole("tabpanel", { name: "Commentary" })).getByText(
        "Initial position · no move selected.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("group", { name: /commentary$/ })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Black wins by checkmate" })).toBeVisible();
  });

  it("updates local pause, flip and confirmed human resignation through the shared controls", async () => {
    const user = userEvent.setup();
    renderRouteScreen(<ArenaReferenceScreen />);
    await user.selectOptions(screen.getByLabelText("Test scenario"), "humanAi");
    await user.click(screen.getByRole("button", { name: "Pause" }));
    expect(screen.getByRole("button", { name: "Resume" })).toHaveFocus();
    expect(screen.getByText("Game paused · Black to move")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Flip board" }));
    expect(screen.getByRole("grid")).toHaveAttribute("data-orientation", "white");
    await user.click(screen.getByRole("button", { name: "Resign Black" }));
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Confirm resignation" }));
    expect(screen.getByRole("heading", { name: "White wins by resignation" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Replay" })).toBeVisible();
  });
});
