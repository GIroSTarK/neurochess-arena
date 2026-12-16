import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createWebI18n } from "../i18n";
import { estimatedCost, pricedInvocationRecords, telemetryDetails } from "../test/ai-invocations";
import { snapshot } from "../test/fixtures";
import { renderLocalized } from "../test/render";

import { CommentaryPanel } from "./commentary-panel";
import { InvocationEvents } from "./invocation-events";
import { MatchHeader } from "./panels/match-header";
import { matchPresentation } from "./presentation";
import { MatchStore } from "./store";
import { TelemetryPanel } from "./telemetry-panel";

function comparisonCells(metric: string) {
  const table = within(screen.getByRole("table", { name: "Compare models" }));
  const row = table.getByRole("rowheader", { name: metric }).closest("tr")!;
  return within(row).getAllByRole("cell");
}

describe("estimated cost views", () => {
  it("labels catalog, command and historical measurements separately in Events", () => {
    const records = pricedInvocationRecords();
    Object.assign(records.turns[0]!.attempts[1]!, {
      durationMs: 0,
      timing: { catalogMs: 19, inferenceMs: null, turnElapsedMs: 103 },
    });
    Object.assign(records.turns[1]!.attempts[0]!, { timing: null, durationMs: 823 });
    renderLocalized(<InvocationEvents records={records} snapshot={telemetryDetails.snapshot} />);
    expect(screen.getByText("19 ms").closest("div")).toHaveTextContent("Catalog requests");
    expect(screen.getByText("103 ms").closest("div")).toHaveTextContent("Turn elapsed");
    expect(screen.getByText("823 ms").closest("div")).toHaveTextContent("Legacy duration");
    expect(screen.queryByText("0 ms")).not.toBeInTheDocument();
  });

  it("shows the cause before terminal telemetry arrives, then distinguishes partial, unknown and zero game cost", () => {
    const details = {
      ...telemetryDetails,
      snapshot: snapshot(["e2e4"], {
        state: "completed",
        result: "1-0",
        terminationReason: "model_technical_loss",
        legalMoves: [],
        version: 2,
      }),
    };
    const records = pricedInvocationRecords();
    const black = records.turns[1]!;
    const attempt = black.attempts[0]!;
    black.acceptedMovePly = null;
    black.invalidOutputCount = 3;
    black.attempts = [1, 2, 3].map((attemptNumber) => ({
      ...attempt,
      id: crypto.randomUUID(),
      attemptNumber,
      outcome: "model_invalid",
      error: { code: "model_invalid", reason: "illegal_move" },
      cost: { status: "unavailable", reason: "usage_missing" },
    }));
    const t = createWebI18n().t;
    const header = (invocations: typeof records | null, invocationsError = false) => {
      const view = matchPresentation(
        {
          ...new MatchStore().get(),
          details,
          invocations,
          invocationsMoveCount: 1,
          invocationsError,
        },
        t,
      );
      return <MatchHeader view={view.header} onViewAttempts={vi.fn()} />;
    };
    const rendered = renderLocalized(header(null));
    expect(screen.getByRole("heading", { name: "White wins · Technical loss" })).toBeVisible();
    expect(screen.getByText("Black returned three invalid responses.")).toBeVisible();
    expect(screen.getByText("Pending")).toBeVisible();
    rendered.rerender(header({ ...records, version: 1 }));
    expect(screen.getByText("Pending")).toBeVisible();
    expect(screen.queryByText(/Known estimate subtotal/)).not.toBeInTheDocument();
    rendered.rerender(header(null, true));
    expect(screen.getByText("Unavailable")).toBeVisible();
    rendered.rerender(header(records));
    expect(screen.getByText("Known estimate subtotal: $0.300000000003")).toBeVisible();
    expect(screen.getByText("Estimated for 3 of 6 attempts")).toBeVisible();
    rendered.rerender(header(records, true));
    expect(screen.getByText("Known estimate subtotal: $0.300000000003")).toBeVisible();
    expect(
      screen.getByText("Could not refresh details. Showing the last received data."),
    ).toBeVisible();
    const attempts = records.turns.flatMap((turn) => turn.attempts);
    for (const entry of attempts) entry.cost = { status: "unavailable", reason: "usage_missing" };
    rendered.rerender(header(records));
    expect(screen.getByText("Unavailable")).toBeVisible();
    expect(screen.getByText("Estimated for 0 of 6 attempts")).toBeVisible();
    expect(screen.queryByText(/Known estimate subtotal|\$0\.00/)).not.toBeInTheDocument();
    for (const entry of attempts) entry.cost = estimatedCost("0.000000000000", entry);
    rendered.rerender(header(records));
    expect(screen.getByText("$0.00")).toBeVisible();
  });

  it("shows logical-turn cost alongside accepted-call measurements and follows replay selection", () => {
    const props = { details: telemetryDetails, records: pricedInvocationRecords() };
    const view = renderLocalized(<CommentaryPanel {...props} selectedPly={1} />);
    expect(screen.getByText("All-attempt estimate")).toBeVisible();
    expect(screen.getByText("$0.300000000003")).toBeVisible();
    expect(screen.getByText("300 ms")).toBeVisible();
    view.rerender(<CommentaryPanel {...props} selectedPly={2} />);
    expect(screen.getByText("$0.000000000004")).toBeVisible();
    expect(screen.queryByText("$0.300000000003")).not.toBeInTheDocument();
    view.rerender(<CommentaryPanel {...props} selectedPly={0} />);
    expect(screen.queryByText("$0.000000000004")).not.toBeInTheDocument();
  });

  it("never borrows the previous AI move's estimate while a new move loads", () => {
    const details = { ...telemetryDetails, snapshot: snapshot(["e2e4", "e7e5", "g1f3"]) };
    renderLocalized(
      <CommentaryPanel
        details={details}
        records={pricedInvocationRecords()}
        selectedPly={3}
        loading
      />,
    );
    expect(screen.queryByText("$0.300000000003")).not.toBeInTheDocument();
    expect(screen.getByText("All-attempt estimate")).toBeVisible();
    expect(screen.getByText("Loading move details…")).toBeVisible();
  });

  it("keeps human moves distinct from AI moves whose history is missing", () => {
    const records = { ...pricedInvocationRecords(), turns: [] };
    const details = {
      ...telemetryDetails,
      configuration: {
        mode: "ai_vs_human" as const,
        seats: {
          white: { type: "human" as const },
          black: telemetryDetails.configuration.seats.black,
        },
      },
    };
    const view = renderLocalized(
      <CommentaryPanel details={details} records={records} selectedPly={1} />,
    );
    expect(screen.getByText("Human move · no model invocation.")).toBeVisible();
    view.rerender(<CommentaryPanel details={details} records={records} selectedPly={2} />);
    expect(screen.getByText("Historical attempts missing")).toBeVisible();
    expect(screen.queryByText("$0.00")).not.toBeInTheDocument();
  });

  it("compares seat colors even when provider and model match, and labels game totals independently of replay", () => {
    const records = pricedInvocationRecords();
    const black = records.turns[1]!.attempts[0]!;
    Object.assign(black, { provider: "openai", modelId: "fixture-white" });
    black.cost = estimatedCost("0.000000000004", black);
    const details = {
      ...telemetryDetails,
      configuration: {
        ...telemetryDetails.configuration,
        seats: {
          white: telemetryDetails.configuration.seats.white,
          black: telemetryDetails.configuration.seats.white,
        },
      },
    };
    renderLocalized(
      <TelemetryPanel
        details={details}
        records={records}
        loading={false}
        error={false}
        onRefresh={vi.fn()}
      />,
    );
    const game = within(screen.getByRole("region", { name: "Game totals" }));
    expect(game.getByText("$0.300000000007")).toBeVisible();
    expect(game.getByText("1,000 ms")).toBeVisible();
    const table = within(screen.getByRole("table", { name: "Compare models" }));
    const headers = table.getAllByRole("columnheader");
    expect(headers[0]).toHaveAccessibleName("Metric");
    expect(headers[1]).toHaveAccessibleName("White OpenAI · fixture-white");
    expect(headers[2]).toHaveAccessibleName("Black OpenAI · fixture-white");
    for (const [metric, white, blackValue] of [
      ["Recorded attempts", "3", "1"],
      ["Total inference time", "600 ms", "400 ms"],
      ["Input tokens", "Reported for 2 of 3 attempts", "10"],
      ["Output tokens", "Reported for 2 of 3 attempts", "5"],
      ["Total tokens", "Reported for 1 of 3 attempts", "20"],
      ["Estimated cost (USD)", "$0.300000000003", "$0.000000000004"],
    ] as const) {
      const cells = comparisonCells(metric);
      expect(cells[0]).toHaveTextContent(white);
      expect(cells[1]).toHaveTextContent(blackValue);
    }
  });

  it("explains incomplete cost while preserving known subtotals, independent metrics and attempt details", () => {
    const records = pricedInvocationRecords();
    records.turns[0]!.attempts[1]!.cost = { status: "unavailable", reason: "usage_missing" };
    const black = records.turns[1]!.attempts[0]!;
    black.cost = estimatedCost("0.000000000000", black);
    const view = renderLocalized(
      <TelemetryPanel
        details={telemetryDetails}
        records={records}
        loading={false}
        error={false}
        onRefresh={vi.fn()}
      />,
    );
    const game = within(screen.getByRole("region", { name: "Game totals" }));
    expect(game.getByText("Usage not reported")).toBeVisible();
    expect(game.getByText("Known estimate subtotal: $0.100000000001")).toBeVisible();
    expect(game.getByText("Estimated for 3 of 4 attempts")).toBeVisible();
    expect(game.getByText("1,000 ms")).toBeVisible();
    const cells = comparisonCells("Estimated cost (USD)");
    const whiteCost = within(cells[0]!);
    expect(whiteCost.getByText("Unavailable")).toBeVisible();
    expect(whiteCost.getByText("Usage not reported")).toBeVisible();
    expect(whiteCost.getByText("Known estimate subtotal: $0.100000000001")).toBeVisible();
    expect(whiteCost.getByText("Estimated for 2 of 3 attempts")).toBeVisible();
    expect(cells[1]).toHaveTextContent(/^\$0\.00$/);
    view.rerender(<InvocationEvents records={records} snapshot={telemetryDetails.snapshot} />);
    expect(screen.getByText("Known estimate subtotal: $0.100000000001")).toBeVisible();
    expect(screen.getByText("Estimated for 2 of 3 attempts")).toBeVisible();
    expect(screen.getByText("$0.100000000001")).toBeVisible();
    expect(screen.getAllByText("$0.00")).toHaveLength(2);
    expect(screen.getByText("Usage not reported")).toBeVisible();
    expect(screen.getAllByText("Input tokens")).toHaveLength(4);
    expect(screen.getAllByText("Output tokens")).toHaveLength(4);
  });

  it("labels an AI seat with no records as unavailable and a human seat as having no AI cost", () => {
    const details = {
      ...telemetryDetails,
      configuration: {
        mode: "ai_vs_human" as const,
        seats: {
          white: { type: "human" as const },
          black: telemetryDetails.configuration.seats.black,
        },
      },
    };
    renderLocalized(
      <TelemetryPanel
        details={details}
        records={{ ...pricedInvocationRecords(), turns: [] }}
        loading={false}
        error={false}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.getByRole("columnheader", { name: /White.*Human/ })).toHaveTextContent(
      "Human · no AI invocation cost.",
    );
    const cells = comparisonCells("Estimated cost (USD)");
    expect(cells[0]).toHaveTextContent("N/A");
    expect(cells[1]).toHaveTextContent("Historical attempts missing");
    expect(screen.queryByText("$0.00")).not.toBeInTheDocument();
  });
});
