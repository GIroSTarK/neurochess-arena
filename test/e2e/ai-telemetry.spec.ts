import AxeBuilder from "@axe-core/playwright";
import {
  gameInvocationsSchema,
  gameSnapshotSchema,
  invocationReportSchema,
  invocationRevisionHeader,
  timedInvocationsMediaType,
} from "@neurochess/contracts";
import type { Page, Route } from "@playwright/test";

import { API_ORIGIN } from "../browser/environment";
import { activate, square } from "../browser/fixtures/game";
import { expect, test } from "../browser/fixtures/playwright";

import { expectArenaTransition, isArenaWide } from "./arena-layout";
import { captureIllustration } from "./screenshots";
import { expectUnbrokenWords, setPseudoLocalization } from "./text-layout";

// Commentary fixtures need a complete report even when intercepting a conditional poll.
async function fetchCommentaryReport(route: Route) {
  const headers = await route.request().allHeaders();
  delete headers[invocationRevisionHeader];
  const response = await route.fetch({ headers });
  const records = invocationReportSchema.parse(await response.json());
  return { response, records };
}

async function showCommentary(page: Page) {
  const tab = page.getByRole("tab", { name: /^Commentary/ });
  if (await isArenaWide(page)) await expect(tab).toHaveCount(0);
  else await tab.click();
}

async function start(page: Page, key: string, human?: "white" | "black") {
  await page.goto("/");
  if (human) {
    await expect(page.getByLabel("Game mode")).toHaveAttribute("aria-disabled", "false");
    await page.getByLabel("Game mode").selectOption("ai_vs_human");
    await page.getByLabel("Your color").selectOption(human);
  }
  for (const color of human ? [human === "white" ? "Black" : "White"] : ["White", "Black"]) {
    const seat = page.getByRole("group", { name: color, exact: true });
    await expect(seat.getByLabel("Provider", { exact: true })).toHaveAttribute(
      "aria-disabled",
      "false",
    );
    await seat
      .getByLabel("Provider", { exact: true })
      .selectOption(key.startsWith("cost-") || color === "White" ? "openai" : "anthropic");
    await seat.getByLabel("API key", { exact: true }).fill(key);
    await seat.getByRole("button", { name: "Load models", exact: true }).click();
    const model = seat.getByRole("combobox", { name: "Model", exact: true });
    await expect(model).toHaveAttribute("aria-disabled", "false");
    await model.fill(key.startsWith("cost-") ? "gpt-4.1-mini" : "model-a");
    await model.press("ArrowDown");
    await model.press("Enter");
  }
  await page.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(page).toHaveURL(/\/games\/[\da-f-]+$/);
  return new URL(page.url()).pathname.split("/").at(-1)!;
}

test("responsive inspector retains one commentary dialog, separate selections and data lifetimes", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page, "telemetry-fixture");
  await page.getByLabel("Delay between moves").selectOption("5000");
  const commentary = page.getByRole("region", {
    name: "Commentary & move details",
    includeHidden: true,
  });
  const read = commentary.getByRole("button", {
    name: "Read full commentary: White · 1. f3",
    exact: true,
  });
  await expect(read).toHaveAttribute("aria-disabled", "false");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toHaveAttribute(
    "aria-disabled",
    "false",
  );
  const transition = await expectArenaTransition(page);
  const board = page.getByRole("grid");
  const boardNode = await board.elementHandle();
  const commentaryNode = await commentary.elementHandle();
  const fen = await board.getAttribute("data-fen");
  await page.getByRole("tab", { name: "Analysis", exact: true }).click();
  const refresh = page.getByRole("button", { name: "Refresh details", exact: true });
  await expect(refresh).toHaveAttribute("aria-disabled", "false");
  let release: (() => void) | undefined;
  const updated = "New commentary received while the reader keeps the original move open.";
  await page.route(
    "**/invocations",
    async (route) => {
      const response = await route.fetch();
      if (!release) {
        expect(route.request().headers()[invocationRevisionHeader]).toBeDefined();
        expect(await response.json()).toMatchObject({ unchanged: true });
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        await route.fulfill({ response });
        return;
      }
      expect(route.request().headers()[invocationRevisionHeader]).toBeUndefined();
      const records = invocationReportSchema.parse(await response.json());
      await route.fulfill({
        response,
        json: {
          ...records,
          turns: records.turns.map((turn) => ({
            ...turn,
            attempts: turn.attempts.map((attempt) => ({
              ...attempt,
              commentary: attempt.outcome === "accepted" ? updated : attempt.commentary,
            })),
          })),
        },
      });
    },
    { times: 2 },
  );
  await expect.poll(() => Boolean(release)).toBe(true);
  const comparison = page.getByRole("region", { name: "Compare models" });
  await expect(comparison.getByText("Details are up to date.", { exact: true })).toBeVisible();
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await read.click();
  const dialog = page.getByRole("dialog", { name: "Commentary · White · 1. f3" });
  const dialogNode = await dialog.elementHandle();
  const frozen = await dialog.textContent();
  let reads = 0;
  let turns = 0;
  let workers = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/invocations")) reads++;
    if (request.url().endsWith("/ai-turn")) turns++;
  });
  page.on("worker", () => {
    workers++;
  });
  for (const width of [
    320,
    390,
    768,
    1024,
    1025,
    transition - 1,
    transition,
    transition + 1,
    1440,
  ]) {
    await page.setViewportSize({ width, height: width === 1440 ? 600 : 900 });
    await expect(dialog.getByRole("button", { name: "Close commentary" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Close commentary" })).toBeFocused();
    expect(await dialog.evaluate((node, original) => node === original, dialogNode)).toBe(true);
    expect(await dialog.textContent()).toBe(frozen);
    expect(await commentary.evaluate((node, original) => node === original, commentaryNode)).toBe(
      true,
    );
    expect(await board.evaluate((node, original) => node === original, boardNode)).toBe(true);
    await expect(board).toHaveAttribute("data-fen", fen!);
    await expect(
      page.getByRole("region", { name: "Commentary & move details", includeHidden: true }),
    ).toHaveCount(1);
  }
  expect({ reads, turns, workers }).toEqual({ reads: 0, turns: 0, workers: 0 });
  release!();
  await expect(commentary.getByText(updated, { exact: true })).toBeVisible();
  expect(await dialog.textContent()).toBe(frozen);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("tab", { name: "Commentary", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tab", { name: "Commentary", exact: true })).toBeFocused();
  await expect(page.getByRole("tab", { name: "Moves", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const more = page.getByRole("button", { name: "More commentary" });
  await more.press("Enter");
  await expect(page.getByRole("tab", { name: "Commentary", exact: true })).toBeFocused();
  await expect(page.getByRole("tab", { name: "Commentary", exact: true })).toBeInViewport();
  await expect(commentary.getByText(updated, { exact: true })).toBeVisible();
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(
      page.getByRole("tab", { name: width === 1440 ? "Analysis" : "Commentary", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await page.evaluate(() => window.scrollTo(0, 0));
    await captureIllustration(page, testInfo, `responsive-inspector-${width}.png`, {
      fullPage: true,
    });
  }
});

test("stored estimates compare identical seats, include retries and follow live and saved replay", async ({
  page,
}, testInfo) => {
  let release: (() => void) | undefined;
  await page.setViewportSize({
    width: page.viewportSize()!.width,
    height: testInfo.project.use.isMobile ? 844 : 900,
  });
  await page.route("**/ai-turn", async (route) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.continue();
  });
  const gameId = await start(page, "cost-fixture");
  await page.getByLabel("Delay between moves").selectOption("5000");
  await expect.poll(() => Boolean(release)).toBe(true);
  release!();
  await showCommentary(page);
  const commentary = page.getByRole("region", {
    name: "Commentary & move details",
    includeHidden: true,
  });
  await expect(commentary.getByText("$0.0024", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Analysis", exact: true }).click();
  const game = page.getByRole("region", { name: "Game totals", exact: true });
  const comparison = page.getByRole("table", { name: "Compare models" });
  const costRow = comparison.getByRole("row", { name: /^Estimated cost \(USD\)/ });
  const costs = costRow.getByRole("cell");
  await expect(game.getByText("$0.0024", { exact: true })).toBeVisible();
  await expect(costs.nth(1).getByText("No attempts recorded", { exact: true })).toBeVisible();
  await page.unroute("**/ai-turn");
  await page.getByLabel("Delay between moves").selectOption("500");
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Black wins by checkmate" })).toBeVisible();
  await expect(game.getByText("$0.006", { exact: true })).toBeVisible();
  await expect(costs).toHaveText(["$0.0036", "$0.0024"]);
  await costRow.scrollIntoViewIfNeeded();
  for (const cell of await costs.all()) await expect(cell).toBeInViewport({ ratio: 1 });
  for (const color of ["White", "Black"]) {
    await expect(
      comparison.getByRole("columnheader", {
        name: `${color} OpenAI · gpt-4.1-mini-2025-04-14`,
        exact: true,
      }),
    ).toBeVisible();
  }
  const response = await page.request.get(`${API_ORIGIN}/games/${gameId}/invocations`);
  const records = gameInvocationsSchema.parse(await response.json());
  expect(
    records.turns[0]!.attempts.map(({ cost }) =>
      cost.status === "estimated" ? cost.amount : cost.reason,
    ),
  ).toEqual(["0.001200000000", "0.001200000000", "0.000000000000"]);
  await page.getByRole("button", { name: "First", exact: true }).click();
  await showCommentary(page);
  await expect(commentary.getByText("Initial position · no move selected.")).toBeVisible();
  await page.getByRole("tab", { name: "Analysis", exact: true }).click();
  await expect(game.getByText("$0.006", { exact: true })).toBeVisible();
  await expect(costs).toHaveText(["$0.0036", "$0.0024"]);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await showCommentary(page);
  await expect(commentary.getByText("$0.0024", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Events", exact: true }).click();
  const events = page.getByRole("tabpanel", { name: "Events", exact: true });
  await expect(events.getByText("$0.00", { exact: true })).toBeVisible();
  await expect(events.getByText("$0.0012", { exact: true })).toHaveCount(5);
  await page.reload();
  await expect(page.getByRole("tab", { name: "Moves", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("tab", { name: "Analysis", exact: true }).click();
  await expect(game.getByText("$0.006", { exact: true })).toBeVisible();
  await costRow.scrollIntoViewIfNeeded();
  await expect(costs.nth(0)).toBeInViewport({ ratio: 1 });
  await expect(costs.nth(1)).toBeInViewport({ ratio: 1 });
  await captureIllustration(page, testInfo, "cost-comparison.png", { scale: "css" });
  const analysis = page.getByRole("tabpanel", { name: "Analysis", exact: true });
  const methodology = analysis.getByText("How totals are calculated", { exact: true });
  const estimateBasis = analysis.getByText(/^USD estimates use stored standard list prices/);
  await expect(estimateBasis).toBeHidden();
  await methodology.press("Enter");
  await expect(estimateBasis).toBeVisible();
  expect((await new AxeBuilder({ page }).include("#arena-match").analyze()).violations).toEqual([]);

  // Identical seats must stay distinguishable and readable at the narrowest enlarged layout.
  await page.setViewportSize({ width: 320, height: 844 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const color of ["White", "Black"]) {
    const identity = page.getByRole("button", {
      name: `View ${color} identity: gpt-4.1-mini-2025-04-14`,
      exact: true,
    });
    await identity.click();
    const dialog = page.getByRole("dialog", { name: `${color} player`, exact: true });
    await expect(dialog).toContainText("gpt-4.1-mini-2025-04-14");
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await page.keyboard.press("Escape");
    await expect(identity).toBeFocused();
  }
});

test("incomplete billing keeps known details while game and seat estimates are unavailable", async ({
  page,
}) => {
  await start(page, "cost-partial-fixture");
  await page.getByLabel("Delay between moves").selectOption("500");
  await expect(page.getByRole("heading", { name: "Black wins by checkmate" })).toBeVisible();
  await page.getByRole("tab", { name: "Analysis", exact: true }).click();
  const game = page.getByRole("region", { name: "Game totals", exact: true });
  await expect(game.getByText("Known estimate subtotal: $0.0024", { exact: true })).toBeVisible();
  await expect(game.getByText("Estimated for 3 of 6 attempts", { exact: true })).toBeVisible();
  await expect(game.getByText("Usage incomplete", { exact: true })).toBeVisible();
  await expect(game.getByText("Service tier unknown", { exact: true })).toBeVisible();
  await expect(
    page
      .getByRole("table", { name: "Compare models" })
      .getByRole("row", { name: /^Estimated cost \(USD\)/ })
      .getByRole("cell")
      .nth(1)
      .getByText("Estimated for 0 of 2 attempts", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "First", exact: true }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await showCommentary(page);
  await expect(
    page
      .getByRole("region", { name: "Commentary & move details", includeHidden: true })
      .getByText("Usage incomplete", { exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Events", exact: true }).click();
  const events = page.getByRole("tabpanel", { name: "Events", exact: true });
  await expect(events.getByText("$0.0012", { exact: true })).toHaveCount(2);
  await expect(events.getByText("$0.00", { exact: true })).toBeVisible();
  await expect(events.getByText("Service tier unknown", { exact: true })).toHaveCount(2);
});

for (const step of [false, true]) {
  test(`shows observed retries during ${step ? "paused Next move" : "automatic play"}`, async ({
    page,
  }, testInfo) => {
    const mobile = testInfo.project.use.isMobile;
    await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    const commands: boolean[] = [];
    let responses = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/ai-turn")) {
        commands.push((request.postDataJSON() as { step: boolean }).step);
      }
    });
    page.on("response", (response) => {
      if (response.url().endsWith("/ai-turn")) responses++;
    });
    const gameId = await start(page, step ? "expired-fixture" : "slow-invalid-fixture");
    if (step) {
      await page.getByRole("button", { name: "Restore keys" }).click();
      await page
        .getByLabel("White · OpenAI · API key", { exact: true })
        .fill("slow-invalid-fixture");
      await page.getByRole("button", { name: "Keep paused" }).click();
      await page.getByRole("button", { name: "Next move", exact: true }).press("Enter");
    }
    for (const retry of [1, 2]) {
      const name = `Invalid response. Retrying (${retry} of 2)…`;
      const heading = page.getByRole("heading", { name, exact: true });
      await expect(heading).toBeVisible();
      await expect(heading).toHaveClass(/\btext-warning\b/);
      await expect(page.getByRole("status").filter({ hasText: name })).toHaveCount(1);
      expect(commands).toEqual(step ? [false, true] : [false]);
      expect(responses).toBe(step ? 1 : 0);
      if (retry === 1 && !step) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await expect(heading).toBeInViewport();
        await captureIllustration(page, testInfo, "observed-retry.png", { scale: "css" });
      }
      if (retry === 1 && step) {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "200%";
        });
        for (const width of [320, 768, 1024]) {
          await page.setViewportSize({ width, height: 844 });
          expect(await heading.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
        }
      }
      // The real poll may observe an invalid result just before the next dispatch starts.
      await expect
        .poll(async () => {
          const released = await page.request.post(API_ORIGIN + "/__test__/release-retry", {
            data: { gameId, retry },
          });
          return released.status();
        })
        .toBe(204);
    }
    await expect(page.getByRole("heading", { name: "Black wins · Technical loss" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Technical loss details" })).toContainText(
      "White returned three invalid responses.",
    );
    await expect(page.getByRole("heading", { name: /Retrying/ })).toHaveCount(0);
    expect(commands).toEqual(step ? [false, true] : [false]);
  });
}

test("technical loss retains estimated spend for attempts that never produced a move", async ({
  page,
}, testInfo) => {
  const mobile = testInfo.project.use.isMobile;
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await start(page, "cost-invalid-fixture");
  await expect(
    page.getByRole("heading", { name: "Black wins · Technical loss", exact: true }),
  ).toBeVisible();
  const result = page.getByRole("region", { name: "Technical loss details" });
  await expect(result.getByText("White returned three invalid responses.")).toBeVisible();
  await expect(result.getByText("Estimated game cost (USD)")).toBeVisible();
  await expect(result.getByText("Recorded attempts: 3")).toBeVisible();
  await expect(result.getByText("$0.0036", { exact: true })).toBeVisible();
  const moves = page.getByRole("tabpanel", { name: "Moves", exact: true });
  await expect(moves.getByText("No moves were accepted.")).toBeVisible();
  await expect(moves.getByText("Confirmed moves will appear here.")).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await captureIllustration(page, testInfo, "technical-loss-result.png", {
    scale: "css",
    fullPage: true,
  });
  await page.getByRole("tab", { name: "Analysis", exact: true }).click();
  const game = page.getByRole("region", { name: "Game totals", exact: true });
  await expect(game.getByText("Recorded attempts: 3", { exact: true })).toBeVisible();
  await expect(game.getByText("$0.0036", { exact: true })).toBeVisible();
  await result.getByRole("button", { name: "View attempts" }).press("Enter");
  const tab = page.getByRole("tab", { name: "Events", exact: true });
  await expect(tab).toBeFocused();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(tab).toBeInViewport();
  const events = page.getByRole("tabpanel", { name: "Events", exact: true });
  await expect(events.getByText("No accepted move for this turn.", { exact: true })).toBeVisible();
  await expect(events.getByText("Invalid responses: 3 of 3", { exact: true })).toBeVisible();
  await expect(events.getByText("$0.0012", { exact: true })).toHaveCount(3);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  for (const width of [320, 768, 1024]) {
    await page.setViewportSize({ width, height: 844 });
    await result.scrollIntoViewIfNeeded();
    await expect(result.getByRole("button", { name: "View attempts" })).toBeInViewport();
    expect(await result.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
});

for (const human of [undefined, "white", "black"] as const) {
  test(`details keep their anchors from the first move through refresh and pause (${human ?? "AI vs AI"})`, async ({
    page,
  }, testInfo) => {
    const touch = Boolean(testInfo.project.use.hasTouch);
    let releaseTurn: (() => void) | undefined;
    await page.route("**/ai-turn", async (route) => {
      await new Promise<void>((resolve) => {
        releaseTurn = resolve;
      });
      await route.continue();
    });
    const longCommentary = "Controls the center while keeping the king safe. ".repeat(30);
    let long = false;
    let hold = false;
    let releaseRecords: (() => void) | undefined;
    await page.route("**/invocations", async (route) => {
      const { response, records } = await fetchCommentaryReport(route);
      if (hold) {
        await new Promise<void>((resolve) => {
          releaseRecords = resolve;
        });
      }
      await route.fulfill({
        response,
        json: {
          ...records,
          turns: records.turns.map((turn) => ({
            ...turn,
            attempts: turn.attempts.map((attempt) => ({
              ...attempt,
              commentary:
                attempt.outcome === "accepted"
                  ? long
                    ? longCommentary
                    : "Controls the center."
                  : attempt.commentary,
            })),
          })),
        },
      });
    });
    await start(page, "telemetry-fixture", human);
    await page.setViewportSize(
      testInfo.project.use.isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    );
    await page.getByLabel("Delay between moves").selectOption("5000");
    await page.evaluate(() => document.fonts.ready);
    const rail = page.getByRole("complementary", { name: "Game details" });
    const preview = page.getByRole("region", { name: "Move commentary", exact: true });
    const stacked = !(await isArenaWide(page));
    await expect(page.getByRole("tab", { name: "Moves", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    if (stacked) {
      await expect(preview).toContainText("No accepted move yet.");
      const controls = (await page.getByRole("region", { name: "Game controls" }).boundingBox())!;
      const summary = (await preview.boundingBox())!;
      const evaluation = (await page
        .getByRole("region", { name: "Stockfish evaluation" })
        .boundingBox())!;
      expect(summary.y).toBeGreaterThanOrEqual(controls.y + controls.height);
      expect(summary.y + summary.height).toBeLessThanOrEqual(evaluation.y);
    } else {
      await expect(preview).toHaveCount(0);
    }
    const previewHeight = stacked ? (await preview.boundingBox())!.height : null;
    const commentary = page.getByRole("region", {
      name: "Commentary & move details",
      includeHidden: true,
    });
    await showCommentary(page);
    const geometry = () =>
      rail.evaluate((element) => {
        const top = element.getBoundingClientRect().top;
        return [
          element.querySelector('[role="tablist"]')!.getBoundingClientRect().top - top,
          ...[...element.querySelectorAll("article")]
            .filter((card) => card.checkVisibility())
            .flatMap((card) => {
              const rect = card.getBoundingClientRect();
              return [
                rect.top - top,
                rect.height,
                card.querySelector("dl")!.getBoundingClientRect().top - top,
              ];
            }),
        ];
      });
    const before = await geometry();
    if (human === "white") {
      await expect(page.getByRole("grid", { name: "Chessboard" })).toHaveAttribute(
        "aria-readonly",
        "false",
      );
      await square(page, "f2").click();
      await square(page, "f3").click();
    }
    await expect.poll(() => Boolean(releaseTurn)).toBe(true);
    hold = true;
    releaseTurn!();
    const move = human === "white" ? "Black · 1. e5" : "White · 1. f3";
    if (stacked) {
      await expect(preview).toContainText(move);
      await expect(preview).toContainText("Loading move details…");
    }
    await expect(commentary.getByRole("heading", { name: move, exact: true })).toBeVisible();
    await expect(commentary.getByText("Loading move details…", { exact: true })).toBeVisible();
    expect(await geometry()).toEqual(before);
    await expect.poll(() => Boolean(releaseRecords)).toBe(true);
    hold = false;
    releaseRecords!();
    await expect(commentary.getByText("Controls the center.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(page.getByRole("button", { name: "Resume", exact: true })).toHaveAttribute(
      "aria-disabled",
      "false",
    );
    await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
    if (stacked) await expect(preview).toContainText("Controls the center.");
    if (!human) {
      await page.getByRole("tab", { name: "Moves", exact: true }).click();
      if (stacked) await preview.scrollIntoViewIfNeeded();
      else await page.evaluate(() => window.scrollTo(0, 0));
      await captureIllustration(page, testInfo, "live-commentary-preview.png", {
        scale: "css",
      });
      await showCommentary(page);
    }
    await expect(rail.getByText("Game paused", { exact: true })).toHaveCount(0);
    await expect(
      rail.getByText(
        human
          ? "Your turn is next. Resume to play your move."
          : "Explore the position. Resume or use Next move.",
        { exact: true },
      ),
    ).toBeVisible();
    expect(await geometry()).toEqual(before);
    const analysis = page.getByRole("tab", { name: "Analysis", exact: true });
    await activate(analysis, touch);
    await expect(analysis).toHaveAttribute("aria-selected", "true");
    const totals = page.getByRole("region", { name: "Compare models" });
    const count = totals
      .getByRole("region", { name: "Game totals", exact: true })
      .getByText(/^Recorded attempts:/);
    await expect(count).toBeVisible();
    const analysisGeometry = await geometry();
    const recordedCount = await count.textContent();
    await expect(
      page.getByRole("button", { name: "Refresh details", exact: true }),
    ).toHaveAttribute("aria-disabled", "false");
    hold = true;
    releaseRecords = undefined;
    long = true;
    await page.getByRole("button", { name: "Refresh details", exact: true }).click();
    await expect.poll(() => Boolean(releaseRecords)).toBe(true);
    await expect(count).toHaveText(recordedCount!);
    await expect(commentary.getByText("Controls the center.", { exact: true })).toHaveCount(1);
    expect(await geometry()).toEqual(analysisGeometry);
    hold = false;
    releaseRecords!();
    await expect(commentary.getByText(longCommentary, { exact: true })).toHaveCount(1);
    if (stacked) {
      const lines = preview.getByText(longCommentary, { exact: true });
      const height = await lines.evaluate(
        (element) =>
          element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight),
      );
      expect(height).toBeCloseTo(2);
      expect((await preview.boundingBox())!.height).toBe(previewHeight);
    }
    expect(await geometry()).toEqual(analysisGeometry);
    await expect(page.getByRole("tab", { name: "Analysis", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await showCommentary(page);
    await expect(commentary.getByText(longCommentary, { exact: true })).toBeVisible();
    expect(await geometry()).toEqual(before);
  });
}

test("accepted-move commentary follows replay; Analysis shows totals and Events includes retries", async ({
  page,
}, testInfo) => {
  const gameId = await start(page, "telemetry-fixture");
  await page.getByLabel("Delay between moves").selectOption("500");
  await expect(page.getByRole("heading", { name: "Black wins by checkmate" })).toBeVisible();
  const final = gameSnapshotSchema.parse(
    await (await page.request.get(`${API_ORIGIN}/games/${gameId}`)).json(),
  );
  await expect(page.getByTestId("evaluation-score")).toHaveText("Black delivered checkmate", {
    timeout: 25_000,
  });
  await expect(page.getByRole("tab", { name: "Moves", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByRole("region", { name: "Compare models" })).toBeHidden();
  await page.getByRole("tab", { name: "Analysis", exact: true }).click();
  const totals = page.getByRole("region", { name: "Compare models" });
  await expect(totals.getByText("Recorded attempts: 6", { exact: true })).toBeVisible();
  const gameTotals = totals.getByRole("region", { name: "Game totals", exact: true });
  await expect(gameTotals.getByText("Unavailable", { exact: true })).toHaveCount(4);
  await expect(gameTotals.getByText("Reported for 3 of 6 attempts", { exact: true })).toHaveCount(
    3,
  );
  const totalText = await gameTotals.textContent();
  await page.getByRole("button", { name: "Refresh details", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Analysis", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const response = await page.request.get(`${API_ORIGIN}/games/${gameId}/invocations`, {
    headers: { accept: timedInvocationsMediaType },
  });
  const records = invocationReportSchema.parse(await response.json());
  const commentary = page.getByRole("region", {
    name: "Commentary & move details",
    includeHidden: true,
  });
  await showCommentary(page);
  await expect(commentary.getByText("No commentary provided", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "First", exact: true }).click();
  await expect(commentary.getByText("Initial position · no move selected.")).toBeVisible();
  await expect(page.getByRole("grid").locator("[data-last-move]")).toHaveCount(0);
  await expect(page.getByTestId("evaluation-marker")).toHaveAttribute("data-ply", "0");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(
    commentary.getByText('<img src=x onerror="alert(1)"> **Viewer note**', { exact: true }),
  ).toBeVisible();
  await expect(commentary.locator("img, script, strong")).toHaveCount(0);
  await expect(
    commentary.getByText(
      `${records.turns[0]!.attempts[2]!.timing!.inferenceMs!.toLocaleString("en")} ms`,
      {
        exact: true,
      },
    ),
  ).toBeVisible();
  await expect(commentary.getByText("0", { exact: true })).toHaveCount(2);
  await expect(commentary.getByText("Total tokens", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("grid")).toHaveAttribute("data-fen", final.moves[0]!.fen);
  await expect(square(page, "f2")).toHaveAttribute("data-last-move", "true");
  await expect(square(page, "f3")).toHaveAttribute("data-last-move", "true");
  await expect(page.getByTestId("evaluation-marker")).toHaveAttribute("data-ply", "1");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(commentary.getByText("No commentary provided", { exact: true })).toBeVisible();
  await expect(commentary.getByText("Unavailable", { exact: true })).toHaveCount(2);
  await expect(page.getByRole("grid")).toHaveAttribute("data-fen", final.moves[1]!.fen);
  await expect(page.getByTestId("evaluation-marker")).toHaveAttribute("data-ply", "2");
  await expect(page.getByRole("heading", { name: "Black wins by checkmate" })).toBeVisible();
  const movesTab = page.getByRole("tab", { name: "Moves", exact: true });
  await movesTab.focus();
  await movesTab.press("ArrowRight");
  if (!(await isArenaWide(page))) {
    await expect(page.getByRole("tab", { name: "Commentary", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowRight");
  }
  await expect(page.getByRole("tab", { name: "Analysis", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tabpanel", { name: "Analysis", exact: true })).toBeVisible();
  expect(await gameTotals.textContent()).toBe(totalText);
  await expect(page.getByTestId("evaluation-selected")).toContainText("Ply 2 · e5");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Events", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  const events = page.getByRole("tabpanel", { name: "Events", exact: true });
  await expect(events.getByText("Invalid responses: 2 of 3", { exact: true })).toBeVisible();
  await expect(events.getByText("Attempt 3 · Move accepted", { exact: true })).toBeVisible();
  expect((await new AxeBuilder({ page }).include("#arena-match").analyze()).violations).toEqual([]);
  await captureIllustration(page, testInfo, "telemetry-replay.png", { fullPage: true });
  await page.getByRole("tab", { name: "Analysis", exact: true }).click();
  await setPseudoLocalization(page, true);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.getByRole("tab", { name: /^Analysis/ }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const panel = page.getByRole("tabpanel", { name: /^Analysis/ });
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await page.getByRole("button", { name: /^Refresh details/ }).scrollIntoViewIfNeeded();
    await expect(page.getByRole("button", { name: /^Refresh details/ })).toBeVisible();
  }
  await captureIllustration(page, testInfo, "telemetry-expanded.png", { fullPage: true });
});

test("provider pause keeps the invalid budget and attempt history through manual retry and stopped replay", async ({
  page,
}, testInfo) => {
  const gameId = await start(page, "retry-fixture");
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Events", exact: true }).click();
  const events = page.getByRole("tabpanel", { name: "Events", exact: true });
  await expect(events.getByText("Invalid responses: 1 of 3", { exact: true })).toBeVisible();
  await expect(events.getByText("Attempt 2 · Provider failure", { exact: true })).toBeVisible();
  await expect(events.getByText("Paused for user-directed retry.", { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Restore keys", exact: true }).click();
  await page.getByLabel("White · OpenAI · API key", { exact: true }).fill("match-fixture");
  await page.getByLabel("Black · Anthropic · API key", { exact: true }).fill("match-fixture");
  await page.getByRole("button", { name: "Keep paused", exact: true }).click();
  const step = page.getByRole("button", { name: "Next move", exact: true });
  await expect(step).toHaveAttribute("aria-disabled", "false");
  const turn = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url() === `${API_ORIGIN}/games/${gameId}/ai-turn`,
  );
  await step.click();
  const response = await turn;
  expect(response.status()).toBe(200);
  const accepted = gameSnapshotSchema.parse(await response.json());
  expect(accepted).toMatchObject({ gameId, state: "paused", moves: [{ uci: "f2f3" }] });
  await expect(page.getByRole("grid")).toHaveAttribute("data-fen", accepted.fen);
  await page.getByRole("tab", { name: "Events", exact: true }).click();
  await expect(events.getByText("Attempt 3 · Move accepted", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("button", { name: "Stop game", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Game stopped", exact: true })).toBeVisible();
  await showCommentary(page);
  await expect(
    page
      .getByRole("region", { name: "Commentary & move details", includeHidden: true })
      .getByText("No commentary provided", { exact: true }),
  ).toBeVisible();
  const previousUrl = page.url();
  const pgn = await page.request.get(`${API_ORIGIN}/games/${gameId}/pgn`);
  expect(pgn.status()).toBe(200);
  await page.getByRole("button", { name: "Start with different settings", exact: true }).click();
  await start(page, "slow-fixture");
  await page.goto(previousUrl);
  await expect(page.getByRole("heading", { name: "Game stopped", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Analysis", exact: true }).click();
  const totals = page.getByRole("region", { name: "Compare models" });
  const gameTotals = totals.getByRole("region", { name: "Game totals", exact: true });
  await expect(gameTotals.getByText("Recorded attempts: 3", { exact: true })).toBeVisible();
  expect(await (await page.request.get(`${API_ORIGIN}/games/${gameId}/pgn`)).json()).toEqual(
    await pgn.json(),
  );
  await page.route("**/invocations", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  );
  await page.getByRole("button", { name: "Refresh details", exact: true }).click();
  await expect(totals.getByText(/Could not refresh details/)).toBeVisible();
  await expect(gameTotals.getByText("Recorded attempts: 3", { exact: true })).toBeVisible();
  await page.unroute("**/invocations");
  await page.getByRole("button", { name: "Refresh details", exact: true }).click();
  await expect(gameTotals.getByText("Recorded attempts: 3", { exact: true })).toBeVisible();
  await captureIllustration(page, testInfo, "telemetry-aborted.png", { fullPage: true });
});

test("live details stay within the primary controls across tabs and long commentary", async ({
  page,
}, testInfo) => {
  await start(page, "telemetry-fixture");
  await page.getByLabel("Delay between moves").selectOption("5000");
  const commentary = page.getByRole("region", {
    name: "Commentary & move details",
    includeHidden: true,
  });
  await showCommentary(page);
  await expect(commentary.getByRole("heading", { name: "Black · 1. e5" })).toBeVisible();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  const desktop = !testInfo.project.use.isMobile;
  const widths = desktop ? [1025, 1280, 1440, 1920] : [320, 390, 768, 1024];
  const rail = page.getByRole("complementary", { name: "Game details" });
  const controls = page.getByRole("region", { name: "Game controls" });
  const preview = page.getByRole("region", { name: "Move commentary", exact: true });
  const anchors = new Map<string, { tabs: number; cards: number[] }>();
  async function checkRail() {
    const railBounds = await rail.boundingBox();
    const controlsBounds = await controls.boundingBox();
    expect(railBounds).not.toBeNull();
    expect(controlsBounds).not.toBeNull();
    if (await isArenaWide(page)) {
      expect(railBounds!.y + railBounds!.height).toBeGreaterThanOrEqual(
        controlsBounds!.y + controlsBounds!.height - 1,
      );
      expect((await page.getByRole("tabpanel").boundingBox())!.height).toBeGreaterThanOrEqual(320);
      expect(
        await rail.evaluate((element) => element.scrollHeight - element.clientHeight),
      ).toBeLessThanOrEqual(1);
      await expect(preview).toHaveCount(0);
    } else {
      expect(railBounds!.y).toBeGreaterThan(controlsBounds!.y + controlsBounds!.height);
      const summary = (await preview.boundingBox())!;
      const evaluation = (await page
        .getByRole("region", { name: "Stockfish evaluation" })
        .boundingBox())!;
      expect(summary.y).toBeGreaterThanOrEqual(controlsBounds!.y + controlsBounds!.height);
      expect(summary.y + summary.height).toBeLessThanOrEqual(evaluation.y);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const geometry = await rail.evaluate((element) => {
      const top = element.getBoundingClientRect().top;
      return {
        tabs: element.querySelector('[role="tablist"]')!.getBoundingClientRect().top - top,
        cards: [...element.querySelectorAll("article")]
          .filter((card) => card.checkVisibility())
          .map((card) => card.getBoundingClientRect().height),
      };
    });
    const anchor = `${page.viewportSize()!.width}-${await page.getByRole("tab", { selected: true }).innerText()}`;
    const previous = anchors.get(anchor);
    if (previous) expect(geometry).toEqual(previous);
    else anchors.set(anchor, geometry);
    await expectUnbrokenWords(rail.locator("button"));
    const moves = page.getByRole("tabpanel", { name: "Moves", exact: true });
    if (await moves.isVisible()) {
      const width = await moves.evaluate((panel) => {
        const history = panel.querySelector('[role="region"][tabindex="0"]')!;
        const table = history.querySelector("table")!;
        return {
          panelLeft: panel.getBoundingClientRect().left,
          panelRight: panel.getBoundingClientRect().right,
          historyLeft: history.getBoundingClientRect().left,
          historyRight: history.getBoundingClientRect().right,
          contentWidth: history.clientWidth,
          tableWidth: table.getBoundingClientRect().width,
        };
      });
      expect(width.historyLeft).toBeCloseTo(width.panelLeft, 0);
      expect(width.historyRight).toBeCloseTo(width.panelRight, 0);
      expect(width.tableWidth).toBeCloseTo(width.contentWidth, 0);
    }
  }
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of ["Moves", "Analysis", "Events"]) {
      await page.getByRole("tab", { name, exact: true }).click();
      await checkRail();
    }
  }
  await page.setViewportSize(desktop ? { width: 1440, height: 900 } : { width: 390, height: 844 });
  await page.getByRole("tab", { name: "Moves", exact: true }).click();
  await captureIllustration(page, testInfo, "telemetry-live-moves.png", { fullPage: true });
  await page.getByRole("tab", { name: "Analysis", exact: true }).click();
  await captureIllustration(page, testInfo, "telemetry-live-analysis.png", {
    fullPage: true,
  });

  const longCommentary =
    "A longer explanation of the selected move and the current position. ".repeat(24);
  await page.route("**/invocations", async (route) => {
    const { response, records } = await fetchCommentaryReport(route);
    await route.fulfill({
      response,
      json: {
        ...records,
        turns: records.turns.map((turn) => ({
          ...turn,
          attempts: turn.attempts.map((attempt) => ({
            ...attempt,
            commentary: attempt.outcome === "accepted" ? longCommentary : attempt.commentary,
          })),
        })),
      },
    });
  });
  await page.getByRole("button", { name: "Refresh details", exact: true }).click();
  await showCommentary(page);
  await expect(commentary.getByText(longCommentary, { exact: true })).toHaveCount(2);
  const previewSizes = await commentary
    .getByText(longCommentary, { exact: true })
    .evaluateAll((elements) =>
      elements.map((element) => {
        const style = getComputedStyle(element);
        return {
          height: element.getBoundingClientRect().height,
          lineHeight: parseFloat(style.lineHeight),
          fontSize: parseFloat(style.fontSize),
        };
      }),
    );
  const headingSize = await commentary
    .getByRole("heading", { name: "Commentary & move details", exact: true })
    .evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  for (const preview of previewSizes) {
    expect(preview.height).toBeCloseTo(preview.lineHeight * 2, 0);
    expect(headingSize).toBeGreaterThan(preview.fontSize);
  }
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of ["Moves", "Analysis", "Events"]) {
      await page.getByRole("tab", { name, exact: true }).click();
      await checkRail();
    }
  }
  await showCommentary(page);
  const read = commentary.getByRole("button", { name: "Read full commentary: Black · 1. e5" });
  // WebKit pointer clicks do not focus buttons; exercise keyboard focus restoration explicitly.
  await read.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Commentary · Black · 1. e5" });
  await expect(dialog.getByText(longCommentary, { exact: true })).toBeVisible();
  const close = dialog.getByRole("button", { name: "Close commentary" });
  await expect(close).toBeInViewport();
  await expect(dialog.getByRole("tooltip", { includeHidden: true })).toHaveCount(0);
  if (desktop) {
    const restBackground = await close.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    const dialogBackground = await dialog.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    await close.hover();
    await expect(close).not.toHaveCSS("background-color", restBackground);
    await expect(close).not.toHaveCSS("background-color", dialogBackground);
    await captureIllustration(dialog, testInfo, "commentary-dialog-hover.png", {
      animations: "disabled",
    });
    await dialog.getByRole("heading").hover();
  }
  const titleBounds = (await dialog
    .getByRole("heading", { name: "Commentary · Black · 1. e5" })
    .boundingBox())!;
  const closeBounds = (await close.boundingBox())!;
  expect(closeBounds.x).toBeGreaterThanOrEqual(titleBounds.x + titleBounds.width);
  expect(closeBounds.y).toBeLessThan(titleBounds.y + titleBounds.height);
  expect(closeBounds.width).toBeGreaterThanOrEqual(44);
  expect(closeBounds.height).toBeGreaterThanOrEqual(44);
  await captureIllustration(dialog, testInfo, "commentary-dialog.png");
  expect((await new AxeBuilder({ page }).include("dialog").analyze()).violations).toEqual([]);
  await dialog.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(close).toBeInViewport();
  await close.click();
  await expect(dialog).toHaveCount(0);
  await expect(read).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(read).toBeFocused();
  await page.getByRole("tab", { name: "Events", exact: true }).click();
  const events = page.getByRole("tabpanel", { name: "Events", exact: true });
  await events.scrollIntoViewIfNeeded();
  await events.focus();
  await expect(events).toBeFocused();
  for (let step = 0; step < 20; step++) {
    await page.keyboard.press("PageDown");
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }
  await expect(events.getByText("Model price unknown", { exact: true }).last()).toBeInViewport();
  expect(await events.evaluate((panel) => panel.scrollTop)).toBeGreaterThan(0);
  expect((await new AxeBuilder({ page }).include("#arena-match").analyze()).violations).toEqual([]);
  await setPseudoLocalization(page, true);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await showCommentary(page);
    await commentary.getByRole("button", { name: /^Read full commentary: Black/ }).click();
    const expanded = page.getByRole("dialog");
    await expect(expanded.getByRole("button", { name: /^Close commentary/ })).toBeInViewport();
    expect(await expanded.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole("tab", { name: /^Analysis/ }).click();
    await page.getByRole("button", { name: /^Refresh details/ }).scrollIntoViewIfNeeded();
    await expect(page.getByRole("button", { name: /^Refresh details/ })).toBeInViewport();
  }
  await page.unrouteAll({ behavior: "wait" });
});
