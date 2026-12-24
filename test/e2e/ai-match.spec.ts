import { text as streamText } from "node:stream/consumers";

import AxeBuilder from "@axe-core/playwright";
import { type GameSnapshot, gameSnapshotSchema } from "@neurochess/contracts";
import type { Page, Request } from "@playwright/test";

import { API_ORIGIN } from "../browser/environment";
import { submitGame } from "../browser/fixtures/game";
import { expect, test } from "../browser/fixtures/playwright";

import { observeCredentialPrivacy } from "./credential-privacy";
import { expectDialogPlacement } from "./dialog-layout";
import { captureIllustration } from "./screenshots";
import { expectSelectArrowSpacing } from "./select-controls";
import { expectUnbrokenWords, setPseudoLocalization } from "./text-layout";

async function configure(page: Page, color: "White" | "Black", key: string) {
  const seat = page.getByRole("group", { name: color, exact: true });
  await expect(seat.getByLabel("Provider", { exact: true })).toHaveAttribute(
    "aria-disabled",
    "false",
  );
  await seat
    .getByLabel("Provider", { exact: true })
    .selectOption(color === "White" ? "openai" : "anthropic");
  await seat.getByLabel("API key", { exact: true }).fill(key);
  await seat.getByRole("button", { name: "Load models", exact: true }).click();
  const model = seat.getByRole("combobox", { name: "Model", exact: true });
  await expect(model).toHaveAttribute("aria-disabled", "false");
  await model.fill("model-a");
  await model.press("ArrowDown");
  await model.press("Enter");
}
async function start(page: Page, white = "match-fixture", black = "match-fixture") {
  await page.goto("/");
  await configure(page, "White", white);
  await configure(page, "Black", black);
  const { details } = await submitGame(page);
  await expect(page.getByRole("grid")).toHaveAttribute("aria-readonly", "true");
  return details.snapshot;
}
async function read(page: Page, gameId: string) {
  const response = await page.request.get(`${API_ORIGIN}/games/${gameId}`);
  expect(response.status()).toBe(200);
  return gameSnapshotSchema.parse(await response.json());
}
async function fillRecovery(page: Page, keepOpen = false) {
  const reenter = page.getByRole("button", { name: "Restore keys", exact: true });
  if (!(await page.getByRole("dialog").isVisible())) await reenter.click();
  await page.getByLabel("White · OpenAI · API key", { exact: true }).fill("match-fixture");
  await page.getByLabel("Black · Anthropic · API key", { exact: true }).fill("match-fixture");
  if (!keepOpen) await page.getByRole("button", { name: "Keep paused", exact: true }).click();
}
async function stop(page: Page) {
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("button", { name: "Stop game", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Game stopped", exact: true })).toBeVisible();
}

test("compact controls keep status near the board and pacing changes never resume paused play", async ({
  page,
}, info) => {
  let turns = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/ai-turn")) turns++;
  });
  const game = await start(page, "slow-fixture");
  await expect(page.getByRole("button", { name: "Next move", exact: true })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  const paused = await read(page, game.gameId);
  const pausedTurns = turns;
  const pacing = page.getByRole("combobox", { name: "Delay between moves" });
  expect(
    await pacing
      .getByRole("option")
      .evaluateAll((options) => options.map((option) => option.getAttribute("value"))),
  ).toEqual(["500", "1500", "5000"]);
  for (const value of ["500", "5000", "1500"]) {
    await pacing.selectOption(value);
    await expect(pacing).toHaveValue(value);
  }
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(pacing).toHaveValue("1500");
    await captureIllustration(page, info, `controls-${width}.png`, { fullPage: true });
  }
  expect(turns).toBe(pausedTurns);
  expect(await read(page, game.gameId)).toEqual(paused);
  const play = page.getByRole("region", { name: "Play area", exact: true });
  await expect(play.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  await expect(play.getByRole("button", { name: /^Resign / })).toHaveCount(0);
  const controls = play.getByRole("region", { name: "Game controls", exact: true });
  await expect(controls.getByRole("combobox")).toHaveCount(0);
  const evaluation = play.getByRole("region", { name: "Stockfish evaluation", exact: true });
  await expect(evaluation.locator("summary")).toHaveText("Details");
  await expect(evaluation.locator("details")).not.toHaveAttribute("open");
  const positions = await Promise.all(
    [play.getByRole("grid"), controls, evaluation, pacing].map((item) => item.boundingBox()),
  );
  for (let index = 1; index < positions.length; index++) {
    expect(positions[index]!.y).toBeGreaterThanOrEqual(
      positions[index - 1]!.y + positions[index - 1]!.height,
    );
  }
  await stop(page);
});

test("an unchanged paused match renews control and polls attempts without transferring either history", async ({
  page,
}) => {
  const { gameId } = await start(page, "quota-fixture");
  const quota = page.getByText(/White · The provider reported a quota/).first();
  await expect(quota).toBeVisible();
  const { version } = await read(page, gameId);
  const [beat, report] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().endsWith(`/${gameId}/controller`) &&
        response.request().headers()["x-neurochess-heartbeat-version"] === String(version),
    ),
    page.waitForResponse(
      (response) =>
        response.url().endsWith(`/${gameId}/invocations`) &&
        Boolean(response.request().headers()["x-neurochess-invocation-revision"]),
    ),
  ]);
  expect(await beat.json()).toEqual({ gameId, version, state: "paused" });
  expect(await report.json()).toEqual({ gameId, version, unchanged: true });
  await expect(quota).toBeVisible();
  await stop(page);
});

test("public Arena completes a match, exposes private replay and PGN, and keeps the previous URL", async ({
  page,
  newContext,
}, testInfo) => {
  await page.setViewportSize(
    testInfo.project.use.isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  );
  const game = await start(page);
  const url = page.url();
  await page.getByLabel("Delay between moves").selectOption("500");
  const flip = page.getByRole("button", { name: "Flip board", exact: true });
  await flip.focus();
  await expect(page.getByRole("heading", { name: "Black wins by checkmate" })).toBeVisible();
  await expect(flip).toBeFocused();
  const final = await read(page, game.gameId);
  expect(final.moves.map(({ uci }) => uci)).toEqual(["f2f3", "e7e5", "g2g4", "d8h4"]);
  expect((await new AxeBuilder({ page }).include("#arena-match").analyze()).violations).toEqual([]);
  const status = page.getByRole("status").and(page.locator('[aria-live="polite"]'));
  const announcements = await status.evaluateHandle((region) => {
    const messages: string[] = [];
    new MutationObserver(() => {
      if (region.textContent) messages.push(region.textContent);
    }).observe(region, { childList: true, subtree: true, characterData: true });
    return messages;
  });
  const first = page.getByRole("button", { name: "First", exact: true });
  await first.press("Enter");
  await expect(first).toBeFocused();
  await expect(page.getByRole("grid")).toHaveAttribute("data-fen", game.fen);
  await expect(status).toHaveText("Replay: starting position.");
  const next = page.getByRole("button", { name: "Next", exact: true });
  for (const message of [
    "White played f3. Position 1 of 4.",
    "Black played e5. Position 2 of 4.",
  ]) {
    await next.press("Enter");
    await expect(status).toHaveText(message);
    await expect(next).toBeFocused();
  }
  await expect(page.getByRole("heading", { name: "Black wins by checkmate" })).toBeVisible();
  await captureIllustration(page, testInfo, "replay-keyboard.png");
  await page.getByRole("button", { name: "Last", exact: true }).click();
  await expect(page.getByRole("grid")).toHaveAttribute("data-fen", final.fen);
  const download = page.waitForEvent("download");
  const downloadPgn = page.getByRole("button", { name: "Download PGN" });
  await downloadPgn.press("Enter");
  const stream = await (await download).createReadStream();
  expect(await streamText(stream)).toBe(final.pgn);
  await expect(status).toHaveText("PGN download started.");
  await expect(downloadPgn).toBeFocused();
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: () => Promise.resolve(),
    });
  });
  const copy = page.getByRole("button", { name: "Copy PGN", exact: true });
  await copy.press("Enter");
  await expect(status).toHaveText("PGN copied.");
  await expect(copy).toBeFocused();
  expect(await announcements.jsonValue()).toEqual([
    "Replay: starting position.",
    "White played f3. Position 1 of 4.",
    "Black played e5. Position 2 of 4.",
    "Black played Qh4#. Position 4 of 4.",
    "PGN download started.",
    "PGN copied.",
  ]);
  await announcements.dispose();
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await captureIllustration(page, testInfo, `replay-${width}.png`, { fullPage: true });
  }
  await page.getByRole("grid").hover();
  await expect(page.getByRole("button", { name: "Download PGN", exact: true })).toHaveCSS(
    "background-color",
    "rgb(11, 22, 38)",
  );
  await expect(page.getByRole("button", { name: "Copy PGN", exact: true })).toHaveCSS(
    "background-color",
    "rgb(11, 22, 38)",
  );
  await expect(page.getByRole("button", { name: "Set up a rematch", exact: true })).toHaveCSS(
    "background-color",
    "rgb(61, 231, 239)",
  );
  await captureIllustration(page, testInfo, "ai-replay.png", { fullPage: true });
  await page.route("**/pgn", (route) => route.fulfill({ status: 200, json: {} }));
  await page.getByRole("button", { name: "Copy PGN", exact: true }).click();
  await expect(
    page
      .getByRole("region", { name: "Private PGN" })
      .getByText("PGN could not be loaded. Try again."),
  ).toBeVisible();
  await expect(status).toHaveText("PGN could not be loaded. Try again.");
  await page.unroute("**/pgn");
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: () => Promise.reject(new DOMException("Denied", "NotAllowedError")),
    });
  });
  await page.getByRole("button", { name: "Copy PGN", exact: true }).click();
  const pgnText = page.getByRole("textbox", { name: "PGN text", exact: true });
  await expect(pgnText).toHaveValue(final.pgn);
  await expect(status).toHaveText(
    "Clipboard access is unavailable. Select the PGN text and copy it manually.",
  );
  await pgnText.focus();
  expect(
    await pgnText.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]),
  ).toEqual([0, final.pgn.length]);
  await expect(page.getByRole("heading", { name: "Black wins by checkmate" })).toBeVisible();
  expect(
    await page.evaluate(() => JSON.stringify({ localStorage, sessionStorage, name: window.name })),
  ).not.toContain("match-fixture");
  await page.getByRole("button", { name: "Set up a rematch", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Set up a game" })).toBeFocused();
  const startRematch = page.getByRole("button", { name: "Start game", exact: true });
  for (const color of ["White", "Black"]) {
    const seat = page.getByRole("group", { name: color, exact: true });
    await expect(startRematch).toBeDisabled();
    await expect(seat.getByLabel("Provider", { exact: true })).toHaveValue(
      color === "White" ? "openai" : "anthropic",
    );
    await expect(seat.getByRole("combobox", { name: "Model", exact: true })).toHaveValue("");
    const key = seat.getByLabel("API key", { exact: true });
    await expect(key).toHaveValue("");
    await key.fill("match-fixture");
    await seat.getByRole("button", { name: "Load models", exact: true }).click();
    await expect(seat.getByRole("combobox", { name: "Model", exact: true })).not.toHaveValue("");
  }
  await expect(startRematch).toBeEnabled();
  const skip = page.getByRole("link", { name: "Skip to main content" });
  await skip.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await expect(startRematch).toBeEnabled();
  await page.goBack();
  await expect(startRematch).toBeEnabled();
  const persisted = await page.evaluate(() =>
    JSON.stringify([location.href, history.state, sessionStorage, localStorage]),
  );
  for (const privateValue of ["match-fixture", "model-a", game.gameId, "Qh4#"]) {
    expect(persisted.includes(privateValue)).toBe(false);
  }
  await page.reload();
  await expect(
    page.getByRole("group", { name: "Black", exact: true }).getByLabel("Provider", { exact: true }),
  ).toHaveValue("openai");
  await page.goto(url);
  await expect(page.getByRole("heading", { name: "Black wins by checkmate" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Moves", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const stranger = await newContext();
  try {
    expect((await stranger.request.get(`${API_ORIGIN}/games/${game.gameId}/replay`)).status()).toBe(
      401,
    );
  } finally {
    await stranger.close();
  }
});

test("Pause, speed, duplicate Next move and Resume use complete server snapshots", async ({
  page,
}, testInfo) => {
  const game = await start(page, "slow-fixture");
  await expectSelectArrowSpacing(page.getByLabel("Delay between moves"));
  await page.getByLabel("Delay between moves").selectOption("5000");
  const pause = page.getByRole("button", { name: "Pause", exact: true });
  await expect(pause).toHaveAttribute("aria-disabled", "false");
  await pause.focus();
  await pause.press("Enter");
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeFocused();
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Re-enter your API keys" })).toHaveCount(0);
  await page.reload();
  await fillRecovery(page);
  const before = await read(page, game.gameId);
  const step = page.getByRole("button", { name: "Next move", exact: true });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const travel = await page.getByRole("grid").evaluateHandle((grid) => {
    const moves: string[] = [];
    grid.addEventListener("transitionrun", (event) => {
      const piece = event.target;
      if (piece instanceof HTMLElement && piece.dataset.travelFrom) {
        const destination = piece.closest<HTMLElement>("[data-square]")?.dataset.square;
        if (destination) moves.push(piece.dataset.travelFrom + destination);
      }
    });
    return moves;
  });
  await step.dblclick();
  await expect
    .poll(async () => (await read(page, game.gameId)).moves.length)
    .toBe(before.moves.length + 1);
  const after = await read(page, game.gameId);
  expect(after.state).toBe("paused");
  expect(after.legalMoves).toEqual([]);
  expect(after.version).toBe(before.version + 1);
  await expect.poll(() => travel.jsonValue()).toEqual([after.moves.at(-1)!.uci]);
  await travel.dispose();
  expect((await new AxeBuilder({ page }).include("#arena-match").analyze()).violations).toEqual([]);
  await captureIllustration(page, testInfo, "ai-paused.png", { fullPage: true });
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect.poll(async () => (await read(page, game.gameId)).moves.length).toBe(2);
  await stop(page);
  expect((await read(page, game.gameId)).state).toBe("aborted");
});

test("single steps can complete checkmate and every paused position remains read-only", async ({
  page,
}) => {
  const game = await start(page, "slow-fixture");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  await page.reload();
  await fillRecovery(page);
  for (let ply = 1; ply <= 4; ply++) {
    const step = page.getByRole("button", { name: "Next move", exact: true });
    await expect(step).toHaveAttribute("aria-disabled", "false");
    await step.click();
    await expect.poll(async () => (await read(page, game.gameId)).moves.length).toBe(ply);
  }
  await expect(page.getByRole("heading", { name: "Black wins by checkmate" })).toBeVisible();
});

test("ordinary Pause preserves keys and details without credential replacement controls", async ({
  page,
}, testInfo) => {
  const game = await start(page);
  await page.getByLabel("Delay between moves").selectOption("5000");
  await expect.poll(async () => (await read(page, game.gameId)).moves.length).toBe(1);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  const keys = page.getByRole("dialog", { name: "Re-enter your API keys" });
  await expect(keys).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toHaveAttribute(
    "aria-disabled",
    "false",
  );
  await expect(page.getByRole("button", { name: /Change API keys|Hide API keys/ })).toHaveCount(0);
  const commentaryTab = page.getByRole("tab", { name: "Commentary", exact: true });
  if (await commentaryTab.count()) await commentaryTab.click();
  await expect(page.getByRole("region", { name: "Commentary & move details" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Moves", exact: true })).toBeVisible();
  await captureIllustration(page, testInfo, "ordinary-pause.png", { fullPage: true });
  await page.getByRole("button", { name: "Next move", exact: true }).click();
  await expect.poll(async () => (await read(page, game.gameId)).moves.length).toBe(2);
  await expect(keys).toHaveCount(0);
  await page.getByLabel("Delay between moves").selectOption("500");
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Black wins by checkmate" })).toBeVisible();
});

test("a provider-rejected key opens only its seat and replacement stays editable until explicit retry", async ({
  page,
  isMobile,
}, testInfo) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  const game = await start(page, "expired-fixture");
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Restore keys", exact: true }).click();
  const whiteKey = page.getByLabel("White · OpenAI · API key", { exact: true });
  await expect(whiteKey).toHaveValue("");
  await expect(page.getByLabel("Black · Anthropic · API key", { exact: true })).toHaveCount(0);
  await expect(
    page
      .getByRole("dialog")
      .getByText("This key is unavailable or was rejected. Enter a replacement, then retry.", {
        exact: true,
      }),
  ).toBeVisible();
  const resume = page.getByRole("button", { name: "Resume game", exact: true });
  await whiteKey.fill("invalid fixture");
  await whiteKey.press("Tab");
  await expect(whiteKey).toHaveAttribute("aria-invalid", "true");
  await expect(whiteKey).toHaveAccessibleDescription(
    /Enter an API key without spaces or line breaks/,
  );
  await expect(resume).toBeDisabled();
  await expect(resume).toHaveAccessibleDescription(/White.*without spaces or line breaks/);
  await captureIllustration(page, testInfo, "recovery-key-format.png", { scale: "css" });
  await whiteKey.clear();
  await whiteKey.pressSequentially("match-fixture");
  await expect(whiteKey).toHaveAttribute("aria-invalid", "false");
  await expect(resume).toBeEnabled();
  await expect(whiteKey).toHaveValue("match-fixture");
  await expect(whiteKey).toBeFocused();
  expect((await read(page, game.gameId)).moves).toHaveLength(0);
  await page.getByRole("button", { name: "Keep paused", exact: true }).click();
  await page.getByRole("button", { name: "Next move", exact: true }).click();
  await expect.poll(async () => (await read(page, game.gameId)).moves.length).toBe(1);
  await expect(page.getByRole("dialog", { name: "Re-enter your API keys" })).toHaveCount(0);
  await page.getByLabel("Delay between moves").selectOption("500");
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Black wins by checkmate" })).toBeVisible();
});

test("recovery fields and match controls reflow with expanded text and keyboard focus", async ({
  page,
}, testInfo) => {
  await start(page, "slow-fixture");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Restore keys", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Re-enter your API keys" })).toBeVisible();
  const blackKey = page.getByLabel("Black · Anthropic · API key", { exact: true });
  await blackKey.fill("invalid fixture");
  await blackKey.press("Tab");
  await setPseudoLocalization(page, true);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    const dialog = page.getByRole("dialog");
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await expectUnbrokenWords(
      dialog.getByRole("button").or(dialog.getByRole("heading")).or(dialog.locator("label")),
    );
    const recoveryResume = page.getByRole("button", { name: /^Resume game/ });
    await recoveryResume.scrollIntoViewIfNeeded();
    await expect(recoveryResume).toBeInViewport();
  }
  await captureIllustration(page, testInfo, "ai-expanded.png", { fullPage: true });
  await page.getByRole("button", { name: /^Keep paused/ }).click();
  await setPseudoLocalization(page, false);
  await stop(page);
});

test("credential dialog retains the board and inspector through dismissal and responsive resizing", async ({
  page,
}, info) => {
  const game = await start(page, "slow-fixture");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await captureIllustration(page, info, `recovery-entry-${width}.png`, { fullPage: true });
  }
  const trigger = page.getByRole("button", { name: "Restore keys", exact: true });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("tab", { name: "Analysis", exact: true }).click();
  const board = await page.getByRole("grid").elementHandle();
  const inspector = await page.getByRole("tablist").elementHandle();
  const paused = await read(page, game.gameId);
  let writes = 0;
  page.on("request", (request) => {
    if (/\/(lifecycle|ai-turn|moves)$/.test(request.url())) writes++;
  });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Re-enter your API keys" });
  const white = dialog.getByLabel("White · OpenAI · API key", { exact: true });
  await white.fill("match-fixture");
  await dialog.getByRole("button", { name: "Show White API key" }).click();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(page.getByRole("tab", { name: "Analysis", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await trigger.click();
  await expect(white).toHaveValue("match-fixture");
  await expect(white).toHaveAttribute("type", "password");
  await dialog.getByLabel("Black · Anthropic · API key", { exact: true }).fill("match-fixture");
  for (const [width, height] of [
    [1440, 600],
    [1440, 900],
    [1024, 900],
    [768, 900],
    [390, 844],
    [320, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(dialog).toBeVisible();
    await expectDialogPlacement(dialog);
    await expect(white).toHaveValue("match-fixture");
    expect(await board.evaluate((node) => node.isConnected)).toBe(true);
    expect(await inspector.evaluate((node) => node.isConnected)).toBe(true);
    const dismiss = dialog.getByRole("button", { name: "Keep paused", exact: true });
    await dismiss.scrollIntoViewIfNeeded();
    await expect(dismiss).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await captureIllustration(page, info, `recovery-dialog-${width}x${height}.png`, {
      scale: "css",
    });
  }
  expect((await new AxeBuilder({ page }).include("dialog").analyze()).violations).toEqual([]);
  // A software keyboard can shrink and pan the visual viewport while layout stays the same size.
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await white.focus();
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { configurable: true, value: 360 });
    Object.defineProperty(viewport, "offsetTop", { configurable: true, value: 60 });
    viewport.dispatchEvent(new Event("resize"));
  });
  await expectDialogPlacement(dialog);
  expect((await dialog.boundingBox())!.y).toBeGreaterThanOrEqual(60);
  const field = await white.boundingBox();
  expect(field!.y).toBeGreaterThanOrEqual(60);
  expect(field!.y + field!.height).toBeLessThanOrEqual(420);
  const resume = dialog.getByRole("button", { name: "Resume game" });
  await resume.focus();
  const action = await resume.boundingBox();
  expect(action!.y).toBeGreaterThanOrEqual(60);
  expect(action!.y + action!.height).toBeLessThanOrEqual(420);
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Reflect.deleteProperty(viewport, "height");
    Reflect.deleteProperty(viewport, "offsetTop");
    document.documentElement.style.fontSize = "";
    viewport.dispatchEvent(new Event("resize"));
  });
  await dialog.getByRole("button", { name: "Keep paused", exact: true }).click();
  expect(writes).toBe(0);
  expect(await read(page, game.gameId)).toEqual(paused);
  await page.getByRole("button", { name: "Next move", exact: true }).click();
  await expect
    .poll(async () => (await read(page, game.gameId)).moves.length)
    .toBe(paused.moves.length + 1);
  await stop(page);
});

test("an uncertain Pause retries the identical command before any continuation", async ({
  page,
}) => {
  const commands: unknown[] = [];
  await page.route("**/lifecycle", async (route) => {
    const command = route.request().postDataJSON() as { action: string };
    if (command.action !== "pause") {
      await route.continue();
      return;
    }
    commands.push(command);
    const response = await route.fetch();
    await route.fulfill(commands.length === 1 ? { json: {} } : { response });
  });
  const game = await start(page, "slow-fixture");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("button", { name: "Retry control", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Retry control", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  expect(commands).toHaveLength(2);
  expect(commands[1]).toEqual(commands[0]);
  expect((await read(page, game.gameId)).moves).toEqual([]);
  await stop(page);
});

test("invalid outputs cause a technical loss while provider failures pause for key update and explicit retry", async ({
  page,
}) => {
  const invalid = await start(page, "invalid-fixture");
  await expect(page.getByRole("heading", { name: /technical loss/i })).toBeVisible();
  expect((await read(page, invalid.gameId)).terminationReason).toBe("model_technical_loss");
  await page.getByRole("tab", { name: "Events", exact: true }).click();
  const events = page.getByRole("tabpanel", { name: "Events", exact: true });
  await expect(events.getByText("Invalid responses: 3 of 3", { exact: true })).toBeVisible();
  await expect(events.getByText("Attempt 3 · Invalid response", { exact: true })).toBeVisible();
  await expect(events.getByText(/Attempt 4/)).toHaveCount(0);
  await page.getByRole("button", { name: "Start with different settings", exact: true }).click();
  await configure(page, "White", "quota-fixture");
  await configure(page, "Black", "match-fixture");
  await page.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(
    page.getByText(/White · The provider reported a quota/, { exact: false }).first(),
  ).toBeVisible();
  await page.reload();
  await fillRecovery(page);
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Black wins by checkmate" })).toBeVisible({
    timeout: 15_000,
  });
});

for (const during of ["inference", "delay"] as const) {
  test(`refresh during ${during} recovers full configuration and requires both keys plus explicit action`, async ({
    page,
  }, testInfo) => {
    const keys = [
      during === "inference" ? "slow-fixture" : "refresh-white-fixture-sentinel",
      "refresh-black-fixture-sentinel",
    ] as const;
    const expectPrivate = observeCredentialPrivacy(page, [...keys, "match-fixture"]);
    const turnsWithOriginalKey: boolean[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/ai-turn")) {
        turnsWithOriginalKey.push(keys.some((key) => request.postData()?.includes(key)));
      }
    });
    const game = await start(page, ...keys);
    if (during === "delay") {
      await page.getByLabel("Delay between moves").selectOption("5000");
      await expect.poll(async () => (await read(page, game.gameId)).moves.length).toBe(1);
    }
    await expect.poll(() => turnsWithOriginalKey).toEqual([true]);
    await expectPrivate();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
    const count = turnsWithOriginalKey.length;
    expect(count).toBe(1);
    await expectPrivate();
    const recovered = await read(page, game.gameId);
    expect(recovered.state).toBe("paused");
    await expect(page.getByRole("button", { name: "Resume", exact: true })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Restore keys", exact: true }).click();
    await expect(page.getByLabel("White · OpenAI · API key", { exact: true })).toHaveValue("");
    await expect(page.getByLabel("Black · Anthropic · API key", { exact: true })).toHaveValue("");
    const recovery = page.getByRole("dialog", { name: "Re-enter your API keys" });
    await expect(recovery).toBeVisible();
    await expect(page.locator('[role="tablist"]')).toHaveCount(1);
    await expect(page.locator('[role="grid"]')).toHaveCount(1);
    await expect(page.locator('[role="grid"]')).toHaveAttribute("data-fen", recovered.fen);
    await captureIllustration(page, testInfo, `key-recovery-${during}.png`, { fullPage: true });
    await page.getByRole("button", { name: "Keep paused", exact: true }).click();
    await expect(recovery).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Moves", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Restore keys", exact: true })).toBeFocused();
    await expect(
      page.getByText("Re-enter the missing API keys before continuing.", { exact: true }),
    ).toBeVisible();
    const resume = page.getByRole("button", { name: "Resume", exact: true });
    await expect(resume).toHaveAttribute("aria-disabled", "true");
    await resume.focus();
    await resume.press("Enter");
    expect(turnsWithOriginalKey).toHaveLength(count);
    await page.getByLabel("Delay between moves").selectOption("5000");
    await fillRecovery(page, true);
    expect(turnsWithOriginalKey).toHaveLength(count);
    await expectPrivate();
    await expect(recovery).toBeVisible();
    await expect(page.locator('[role="tablist"]')).toHaveCount(1);
    expect((await new AxeBuilder({ page }).include("dialog").analyze()).violations).toEqual([]);
    if (during === "inference") {
      await page.getByRole("button", { name: "Keep paused", exact: true }).click();
    }
    await page
      .getByRole("button", { name: during === "delay" ? "Resume game" : "Next move", exact: true })
      .click();
    await expect
      .poll(async () => (await read(page, game.gameId)).moves.length)
      .toBe(recovered.moves.length + 1);
    expect(turnsWithOriginalKey.slice(count)).toEqual([false]);
    await expectPrivate();
    await stop(page);
  });
}

test(
  "Stop requires fresh confirmation after recovery in another tab",
  { tag: "@controller-protocol" },
  async ({ page, context }) => {
    const game = await start(page, "quota-fixture");
    await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
    const before = await read(page, game.gameId);
    const release = Promise.withResolvers<void>();
    const versions: number[] = [];
    await page.route("**/lifecycle", async (route) => {
      const command = route.request().postDataJSON() as { action: string; expectedVersion: number };
      if (command.action === "abort") {
        versions.push(command.expectedVersion);
        await release.promise;
      }
      await route.continue();
    });
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await page.getByRole("button", { name: "Stop game", exact: true }).click();
    await expect.poll(() => versions).toEqual([before.version]);
    const other = await context.newPage();
    const conflict = page.waitForResponse((response) => response.url().endsWith("/lifecycle"));
    try {
      await other.goto(page.url());
      await expect
        .poll(async () => (await read(other, game.gameId)).version)
        .toBe(before.version + 1);
    } finally {
      release.resolve();
      await other.close();
    }
    expect((await conflict).status()).toBe(409);
    await expect(page.getByRole("button", { name: "Synchronize and pause" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry control" })).toHaveCount(0);
    expect(versions).toEqual([before.version]);
    expect((await read(page, game.gameId)).state).toBe("paused");
    await stop(page);
    expect(versions).toEqual([before.version, before.version + 1]);
  },
);

test(
  "a competing tab fences the old controller and an absent tab pauses between calls",
  { tag: "@controller-protocol" },
  async ({ page, context }) => {
    const game = await start(page);
    await page.getByLabel("Delay between moves").selectOption("5000");
    await expect.poll(async () => (await read(page, game.gameId)).moves.length).toBe(1);
    const other = await context.newPage();
    try {
      await other.goto(page.url());
      await expect(other.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
      await page.bringToFront();
      await expect(page.getByText(/This tab lost control/).first()).toBeVisible();
      await other.bringToFront();
      await fillRecovery(other);
      await other.getByLabel("Delay between moves").selectOption("5000");
      await other.getByRole("button", { name: "Resume", exact: true }).click();
      await expect.poll(async () => (await read(other, game.gameId)).moves.length).toBe(2);
      await other.close();
      await expect
        .poll(async () => (await read(page, game.gameId)).state, { timeout: 20_000 })
        .toBe("paused");
      expect((await read(page, game.gameId)).moves).toHaveLength(2);
    } finally {
      if (!other.isClosed()) await other.close();
    }
  },
);

test("lost turn acknowledgement blocks automatic dispatch until explicit synchronization", async ({
  page,
}) => {
  let calls = 0;
  let committed: GameSnapshot | undefined;
  await page.route("**/ai-turn", async (route) => {
    calls++;
    const response = await route.fetch();
    committed = gameSnapshotSchema.parse(await response.json());
    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  const game = await start(page);
  await expect(page.getByRole("button", { name: "Synchronize and pause" })).toBeVisible();
  expect(calls).toBe(1);
  await expect(page.getByRole("grid")).toHaveAttribute("data-fen", game.fen);
  await page.getByRole("button", { name: "Synchronize and pause" }).click();
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  expect((await read(page, game.gameId)).moves).toEqual(committed?.moves);
  expect(calls).toBe(1);
  await page.unroute("**/ai-turn");
  await stop(page);
});

test(
  "network loss between calls expires presence without a snapshot read performing recovery",
  { tag: "@controller-protocol" },
  async ({ page }) => {
    await page.route("**/controller", async (route) => {
      const body = route.request().postDataJSON() as { action: string };
      if (body.action === "heartbeat") await route.fulfill({ json: {} });
      else await route.continue();
    });
    const game = await start(page);
    await page.getByLabel("Delay between moves").selectOption("5000");
    await expect(page.getByRole("button", { name: "Synchronize and pause" })).toBeVisible();
    await expect
      .poll(async () => (await read(page, game.gameId)).state, { timeout: 20_000 })
      .toBe("paused");
    expect((await read(page, game.gameId)).moves).toHaveLength(1);
  },
);

test("closing the controlling tab during inference pauses without accepting its late move", async ({
  page,
  context,
}) => {
  const game = await start(page, "slow-fixture");
  await expect
    .poll(async () => {
      const records = await page.request.get(`${API_ORIGIN}/games/${game.gameId}/invocations`);
      const payload = (await records.json()) as { turns: { attempts: unknown[] }[] };
      return payload.turns[0]?.attempts.length;
    })
    .toBe(1);
  await page.close();
  const state = async () =>
    gameSnapshotSchema.parse(
      await (await context.request.get(`${API_ORIGIN}/games/${game.gameId}`)).json(),
    );
  await expect.poll(async () => (await state()).state, { timeout: 20_000 }).toBe("paused");
  expect((await state()).moves).toEqual([]);
});

test("Stop can still interrupt an uncommitted AI move", async ({ page }) => {
  const game = await start(page, "slow-fixture");
  await expect
    .poll(async () => {
      const records = await page.request.get(`${API_ORIGIN}/games/${game.gameId}/invocations`);
      const payload = (await records.json()) as { turns: { attempts: { outcome: string }[] }[] };
      return payload.turns[0]?.attempts[0]?.outcome;
    })
    .toBe("in_flight");
  await stop(page);
  expect(await read(page, game.gameId)).toMatchObject({ state: "aborted", version: 1, moves: [] });
});

test("Stop needs fresh confirmation after a committed AI move with a delayed acknowledgement", async ({
  page,
}) => {
  const released = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<Request>();
  let turnRequests = 0;
  const countTurn = (request: Request) => {
    if (request.method() === "POST" && request.url().endsWith("/ai-turn")) turnRequests++;
  };
  page.on("request", countTurn);
  await page.clock.install();
  await page.route("**/ai-turn", async (route) => {
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    entered.resolve(route.request());
    await released.promise;
    await route.fulfill({ response });
  });
  try {
    const game = await start(page);
    await page.getByLabel("Delay between moves").selectOption("500");
    const request = await entered.promise;
    expect(turnRequests).toBe(1);
    const committed = await read(page, game.gameId);
    expect(committed.moves).toHaveLength(1);
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await page.getByRole("button", { name: "Stop game", exact: true }).click();
    await expect(page.getByRole("button", { name: "Synchronize and pause" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry control" })).toHaveCount(0);
    await expect(page.getByRole("grid")).toHaveAttribute("data-fen", committed.fen);
    expect(await read(page, game.gameId)).toEqual(committed);
    await stop(page);
    released.resolve();
    await page.unrouteAll({ behavior: "wait" });
    const response = await request.response();
    if (response) {
      expect(await response.finished()).toBeNull();
    } else {
      expect(request.failure()?.errorText).toMatch(
        /^(?:net::ERR_ABORTED|NS_BINDING_ABORTED|cancelled|Load request cancelled)$/,
      );
    }

    // Let response handling and a full playback delay elapse before checking the client.
    await page.clock.runFor(1_000);
    await expect(page.getByRole("heading", { name: "Game stopped", exact: true })).toBeFocused();
    await expect(page.getByRole("button", { name: "Set up a rematch", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Download PGN", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^(Pause|Resume|Next move|Stop)$/ })).toHaveCount(
      0,
    );
    expect(turnRequests).toBe(1);
    const final = await read(page, game.gameId);
    expect(final.state).toBe("aborted");
    await expect(page.getByRole("grid")).toHaveAttribute("data-fen", final.fen);
  } finally {
    released.resolve();
    await page.unrouteAll({ behavior: "wait" });
    page.off("request", countTurn);
  }
});
