import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";

import { API_ORIGIN, WEB_ORIGIN } from "../browser/environment";
import { startSandbox, submitGame } from "../browser/fixtures/game";
import { expect, test } from "../browser/fixtures/playwright";

import { observeCredentialPrivacy } from "./credential-privacy";
import { captureIllustration } from "./screenshots";
import { expectSelectArrowSpacing } from "./select-controls";
import { expectUnbrokenWords, setPseudoLocalization } from "./text-layout";

async function configure(
  page: Page,
  color: "White" | "Black",
  { search = "model-a", key = `${color}-fixture-sentinel` }: { search?: string; key?: string } = {},
) {
  const seat = page.getByRole("group", { name: color, exact: true });
  await expect(seat.getByLabel("Provider", { exact: true })).toHaveAttribute(
    "aria-disabled",
    "false",
  );
  await seat.getByLabel("Provider", { exact: true }).selectOption("openai");
  await seat.getByLabel("API key", { exact: true }).fill(key);
  await seat.getByRole("button", { name: "Load models", exact: true }).click();
  await expect(seat.getByText("Models loaded. Choose a model to continue.")).toBeVisible();
  const model = seat.getByRole("combobox", { name: "Model", exact: true });
  await model.focus();
  await model.fill(search);
  await model.press("ArrowDown");
  await model.press("Enter");
  await expect(model).toBeFocused();
  await expect(model).toHaveValue(
    search === "model-a" ? "Model A (test fixture)" : /Long test model/,
  );
  return seat;
}

// Headless Chromium otherwise hides the native scrollbar used by the regression test.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

test("stacked AI seats keep independent mounted fields through Done, Edit and desktop resize", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const white = await configure(page, "White");
  const black = await configure(page, "Black");
  const whiteKey = white.getByLabel("API key", { exact: true });
  const originalKey = await whiteKey.elementHandle();
  const start = page.getByRole("button", { name: "Start game" });
  const before = await start.evaluate((button) => button.getBoundingClientRect().top + scrollY);
  const editWhite = white.getByRole("button", { name: "Edit White" });
  const doneWhite = white.getByRole("button", { name: "Done with White" });
  const advancedWhite = white.getByText("Advanced parameters", { exact: true });
  await advancedWhite.press("Tab");
  await expect(doneWhite).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(editWhite).toBeFocused();
  await expect(whiteKey).toBeHidden();
  await expect(
    white.getByText("Model A (test fixture)", { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await black.getByText("Advanced parameters", { exact: true }).click();
  const tokens = black.getByLabel("Maximum output tokens", { exact: true });
  await tokens.fill("512");
  await black.getByRole("button", { name: "Done with Black" }).press("Enter");
  await expect(start).toBeEnabled();
  expect(
    await start.evaluate((button) => button.getBoundingClientRect().top + scrollY),
  ).toBeLessThan(before);
  await page.evaluate(() => window.scrollTo(0, 0));
  await captureIllustration(page, testInfo, "setup-summaries-390.png", {
    fullPage: true,
    scale: "css",
  });

  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await page.keyboard.press("Shift+Tab");
  await expect(editWhite).toBeFocused();
  await page.keyboard.press("Enter");
  const provider = white.getByLabel("Provider", { exact: true });
  await expect(provider).toBeFocused();
  await expect(provider).toBeInViewport({ ratio: 1 });
  await expect(whiteKey).toHaveAttribute("type", "password");
  await expect(whiteKey).toHaveValue("White-fixture-sentinel");
  await expect(white.getByRole("combobox", { name: "Model", exact: true })).toHaveValue(
    "Model A (test fixture)",
  );
  await expect(tokens).toBeHidden();
  await white.getByRole("button", { name: "Show key" }).click();
  await expect(whiteKey).toHaveAttribute("type", "text");
  await advancedWhite.press("Tab");
  await expect(doneWhite).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(editWhite).toBeFocused();
  await expect(editWhite).toBeInViewport({ ratio: 1 });
  expect(await editWhite.evaluate((button) => getComputedStyle(button).outlineStyle)).not.toBe(
    "none",
  );
  for (const width of [320, 768, 1024]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(editWhite).toBeVisible();
    await expect(whiteKey).toBeHidden();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1);
  }

  await page.evaluate(() => {
    document.documentElement.style.fontSize = "100%";
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(editWhite).toBeHidden();
  await expect(provider).toBeFocused();
  await expect(whiteKey).toBeVisible();
  await expect(whiteKey).toHaveAttribute("type", "password");
  expect(await whiteKey.evaluate((key, original) => key === original, originalKey)).toBe(true);
  await expect(tokens).toBeVisible();
  await expect(tokens).toHaveValue("512");
  const whiteBox = (await white.boundingBox())!;
  const blackBox = (await black.boundingBox())!;
  expect(whiteBox.y).toBe(blackBox.y);
  expect(whiteBox.width).toBeCloseTo(blackBox.width, 0);
  await black.getByText("Advanced parameters", { exact: true }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await captureIllustration(page, testInfo, "setup-columns-1440.png", {
    fullPage: true,
    scale: "css",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("Game mode").selectOption("ai_vs_human");
  await expect(black.getByRole("button", { name: /Done with|Edit Black/ })).toHaveCount(0);
  await expect(black.getByLabel("API key", { exact: true })).toHaveValue("Black-fixture-sentinel");
  await expect(start).toBeEnabled();
});

test("model discovery groups results by capability and keeps unavailable models inspectable", async ({
  page,
  isMobile,
}, testInfo) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await page.goto("/");
  const white = await configure(page, "White");
  const input = white.getByRole("combobox", { name: "Model", exact: true });
  await input.evaluate((field) => field.scrollIntoView({ block: "center" }));
  await input.click();
  const list = white.getByRole("listbox", { name: "Model", exact: true });
  const options = list.getByRole("option");
  await captureIllustration(page, testInfo, "model-catalog.png");
  await expect(options).toHaveText([
    /^Model A /,
    /^Long test model /,
    /^fixture\/unknown/,
    /^Unsupported model /,
  ]);
  await expect(list.getByRole("group", { name: "Can play chess" }).getByRole("option")).toHaveCount(
    2,
  );
  const unknown = list.getByRole("group", { name: "Support unknown" }).getByRole("option");
  const unsupported = list.getByRole("group", { name: "Cannot play chess" }).getByRole("option");
  await expect(unknown.getByText("fixture/unknown", { exact: true })).toHaveCount(1);
  for (const option of [options.nth(1), unknown, unsupported]) {
    await input.press("ArrowDown");
    await expect(input).toHaveAttribute(
      "aria-activedescendant",
      (await option.getAttribute("id"))!,
    );
    await expect(option).toBeInViewport();
  }
  await expect(unsupported).toBeDisabled();
  await expect(unsupported).toContainText("This model does not support move generation.");
  await input.press("ArrowUp");
  await expect(input).toHaveAttribute("aria-activedescendant", (await unknown.getAttribute("id"))!);

  await input.fill("fixture/model-a");
  await expect(options).toHaveText([/^Model A /]);
  await input.fill("EXPERIMENTAL REASONING");
  await expect(options).toHaveText([/^Long test model /]);
  await input.fill("fixture/unknown");
  await input.press("Enter");
  await expect(input).toHaveValue("fixture/unknown");
  await expect(white.getByText("fixture/unknown", { exact: true })).toHaveCount(1);

  await input.click();
  await input.fill("fixture/unsupported");
  await expect(options).toHaveCount(1);
  await expect(unsupported).toBeVisible();
  // Exercise a real pointer click even though Playwright respects aria-disabled.
  await unsupported.click({ force: true });
  await expect(list).toBeVisible();
  await input.press("Enter");
  await expect(list).toBeVisible();
  await input.press("Escape");
  await expect(list).toBeHidden();
  await expect(input).toHaveValue("fixture/unknown");
  await expect(input).toBeFocused();
});

test("key visibility is disabled for empty fields and resets after clearing", async ({ page }) => {
  await page.goto("/");
  const white = page.getByRole("group", { name: "White", exact: true });
  const black = page.getByRole("group", { name: "Black", exact: true });
  await expect(white.getByLabel("Provider", { exact: true })).toHaveAttribute(
    "aria-disabled",
    "false",
  );
  const input = white.getByLabel("API key", { exact: true });
  const show = white.getByRole("button", { name: "Show key", exact: true });
  await expect(show).toHaveAttribute("aria-disabled", "true");
  await show.focus();
  await show.press("Enter");
  await expect(input).toHaveAttribute("type", "password");
  await input.fill("visibility-fixture");
  await expect(show).toHaveAttribute("aria-disabled", "false");
  await expect(black.getByRole("button", { name: "Show key", exact: true })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await show.click();
  await expect(input).toHaveAttribute("type", "text");
  await input.clear();
  await expect(show).toHaveAttribute("aria-disabled", "true");
  await expect(input).toHaveAttribute("type", "password");
  await input.fill("replacement-fixture");
  await expect(show).toHaveAttribute("aria-disabled", "false");
  await expect(input).toHaveAttribute("type", "password");
});

test("setup selects share arrow spacing and revealing a key preserves field widths", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  const white = await configure(page, "White");
  const black = await configure(page, "Black");
  for (const seat of [white, black]) {
    await seat.getByText("Advanced parameters", { exact: true }).click();
    await expectSelectArrowSpacing(seat.getByLabel("Provider", { exact: true }));
    await expectSelectArrowSpacing(seat.getByLabel("Reasoning effort", { exact: true }));
  }
  await expect(page.locator("select")).toHaveCount(5);
  await expectSelectArrowSpacing(page.getByRole("combobox", { name: "Game mode", exact: true }));
  const input = white.getByLabel("API key", { exact: true });
  const reveal = white.getByRole("button", { name: "Show key", exact: true });
  const inputBefore = await input.boundingBox();
  const revealBefore = await reveal.boundingBox();
  await reveal.focus();
  await reveal.press("Space");
  const hide = white.getByRole("button", { name: "Hide key", exact: true });
  await expect(hide).toBeFocused();
  await expect(input).toHaveAttribute("type", "text");
  expect((await input.boundingBox())!.width).toBeCloseTo(inputBefore!.width, 1);
  expect((await hide.boundingBox())!.width).toBeCloseTo(revealBefore!.width, 1);
  await captureIllustration(page, testInfo, "setup-revealed-key.png", { fullPage: true });
  await hide.press("Space");
  await expect(input).toHaveAttribute("type", "password");
  expect((await input.boundingBox())!.width).toBeCloseTo(inputBefore!.width, 1);
});

test("native model-list scrolling keeps the list open and allows selection", async ({
  page,
  browserName,
  isMobile,
}) => {
  await page.goto("/");
  const white = await configure(page, "White");
  const input = white.getByRole("combobox", { name: "Model", exact: true });
  await input.click();
  const list = white.getByRole("listbox", { name: "Model", exact: true });
  await expect(list).toBeVisible();
  // Size exposed native scrollbars without reserving an empty gutter on overlay-only ports.
  await page.addStyleTag({
    content: '[role="listbox"]::-webkit-scrollbar { width: 16px; }',
  });
  await list.scrollIntoViewIfNeeded();
  const geometry = await list.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const gutter = box.width - element.clientWidth;
    const thumbHeight = Math.max(16, element.clientHeight ** 2 / element.scrollHeight);
    return {
      x: box.right - gutter / 2,
      y: box.top + thumbHeight / 2,
      height: element.clientHeight,
      scrollHeight: element.scrollHeight,
      gutter,
    };
  });
  expect(geometry.scrollHeight).toBeGreaterThan(geometry.height);
  // Both Chromium projects expose the sized scrollbar, so they must keep exercising the drag.
  if (browserName === "chromium") expect(geometry.gutter).toBeGreaterThan(2);
  if (geometry.gutter > 2) {
    await page.mouse.move(geometry.x, geometry.y);
    await page.mouse.down();
    await page.mouse.move(geometry.x, geometry.y + geometry.height * 0.65, { steps: 8 });
    await page.mouse.up();
  } else if (browserName === "webkit" && isMobile) {
    for (let step = 0; step < 4; step++) await input.press("ArrowDown");
  } else {
    // Overlay scrollbars do not expose a reserved gutter to drag.
    await list.hover();
    await page.mouse.wheel(0, geometry.height);
  }
  await expect(input).toHaveAttribute("aria-expanded", "true");
  await expect(list).toBeVisible();
  await expect(input).toBeFocused();
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await list.getByRole("option", { name: /Long test model/ }).click();
  await expect(input).toHaveValue(/Long test model/);
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await input.click();
  await input.press("Tab");
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await input.click();
  await page.getByRole("heading", { name: "Set up a game" }).click();
  await expect(input).toHaveAttribute("aria-expanded", "false");
});

test("model results overlay the form without moving the selection, parameters or page", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  await configure(page, "White");
  const white = page.getByRole("group", { name: /^White\b/ });
  const input = white.getByRole("combobox", { name: /^Model\b/ });
  const selection = white.locator('[id$="-selection"]');
  const parameters = white.getByText(/^Advanced parameters/);
  const list = white.getByRole("listbox", { name: /^Model\b/ });
  for (const enlarged of [false, true]) {
    await setPseudoLocalization(page, enlarged);
    await page.evaluate((large) => {
      document.documentElement.style.fontSize = large ? "200%" : "100%";
    }, enlarged);
    for (const placement of ["center", "end"] as const) {
      await input.evaluate((element, block) => element.scrollIntoView({ block }), placement);
      const before = {
        selection: await selection.boundingBox(),
        parameters: await parameters.boundingBox(),
        scroll: await page.evaluate(() => scrollY),
      };
      await input.click();
      await expect(list).toBeVisible();
      expect((await selection.boundingBox())!.y).toBeCloseTo(before.selection!.y, 1);
      expect((await parameters.boundingBox())!.y).toBeCloseTo(before.parameters!.y, 1);
      expect(await page.evaluate(() => scrollY)).toBeCloseTo(before.scroll, 1);
      const popup = await list.boundingBox();
      const field = await input.boundingBox();
      expect(popup!.x).toBeGreaterThanOrEqual(field!.x);
      expect(popup!.x + popup!.width).toBeLessThanOrEqual(field!.x + field!.width);
      expect(popup!.y).toBeGreaterThanOrEqual(8);
      expect(popup!.y + popup!.height).toBeLessThanOrEqual(
        (await page.evaluate(() => innerHeight)) - 8,
      );
      for (let index = 0; index < 3; index++) await input.press("ArrowDown");
      expect(await page.evaluate(() => scrollY)).toBeCloseTo(before.scroll, 1);
      await input.fill("no-such-model");
      await expect(white.getByText(/No matching models/)).toBeVisible();
      expect((await parameters.boundingBox())!.y).toBeCloseTo(before.parameters!.y, 1);
      await input.press("Escape");
      await expect(input).toHaveValue("Model A (test fixture)");
      await expect(input).toBeFocused();
      expect((await selection.boundingBox())!.y).toBeCloseTo(before.selection!.y, 1);
      expect((await parameters.boundingBox())!.y).toBeCloseTo(before.parameters!.y, 1);
    }
  }
  await setPseudoLocalization(page, false);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "100%";
  });
  await input.click();
  await captureIllustration(page, testInfo, "model-overlay.png", { fullPage: true });
});

test("a lost Start response requires an explicit return before recovery and never starts inference", async ({
  page,
}) => {
  await page.addInitScript((endpoint) => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      if (response.url === endpoint && response.status === 201) {
        // Let the fixture observe the committed game for cleanup before hiding the reply.
        await response.arrayBuffer();
        throw new TypeError("Lost creation response");
      }
      return response;
    };
  }, API_ORIGIN + "/games");
  await page.goto("/");
  const white = await configure(page, "White");
  await configure(page, "Black");
  await white.getByText("Advanced parameters", { exact: true }).click();
  await white.getByLabel("Temperature", { exact: true }).fill("0.4");
  const writes: string[] = [];
  page.on("request", (request) => {
    const { origin, pathname } = new URL(request.url());
    if (origin === API_ORIGIN && request.method() === "POST") writes.push(pathname);
  });
  await page.getByRole("button", { name: "Start game" }).click();
  await page.getByRole("button", { name: "Check existing game" }).click();
  await expect(page.getByText("Temperature · 0.4")).toBeVisible();
  await expect(page.getByText("OpenAI · fixture/model-a", { exact: false })).toHaveCount(2);
  await expect(page).toHaveURL(WEB_ORIGIN + "/");
  expect(writes.filter((path) => path.startsWith("/games"))).toEqual(["/games"]);
  await page.getByRole("button", { name: "Return to game" }).click();
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Restore keys" })).toBeVisible();
  expect(writes.filter((path) => path.startsWith("/games"))).toEqual([
    "/games",
    expect.stringMatching(/^\/games\/[\da-f-]+\/lifecycle$/),
  ]);
});

test("Arena starts with independent seat settings and keeps session keys private through recovery", async ({
  page,
  context,
  isMobile,
}, testInfo) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  const whiteKey = "slow-fixture";
  const blackKey = "Black-fixture-sentinel";
  const posts: { path: string; white: boolean; black: boolean }[] = [];
  const turns = () => posts.filter((post) => post.path.endsWith("/ai-turn"));
  const apiReads: string[] = [];
  const expectPrivate = observeCredentialPrivacy(page, [whiteKey, blackKey]);
  page.on("request", (request) => {
    const { origin, pathname } = new URL(request.url());
    if (origin !== API_ORIGIN) return;
    if (request.method() === "GET") apiReads.push(pathname);
    if (request.method() === "POST") {
      const body = request.postData() ?? "";
      posts.push({
        path: pathname,
        white: body.includes(whiteKey),
        black: body.includes(blackKey),
      });
    }
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Start game" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await expect(
    page.getByRole("group", { name: "White", exact: true }).getByLabel("Provider", { exact: true }),
  ).toHaveAttribute("aria-disabled", "false");
  expect(apiReads).toContain("/api/auth/get-session");
  expect(apiReads.filter((path) => path !== "/api/auth/get-session")).toEqual([
    "/games/unfinished",
  ]);
  expect(posts).toEqual([]);
  expect(
    (await context.cookies(API_ORIGIN))
      .map((cookie) => cookie.name)
      .filter((name) => name !== "neurochess_test_client"),
  ).toEqual([]);
  const white = await configure(page, "White", { key: whiteKey });
  const black = await configure(page, "Black", { key: blackKey });
  await white.getByText("Advanced parameters", { exact: true }).click();
  await white.getByLabel("Temperature", { exact: true }).fill("1e");
  await white.getByLabel("Temperature", { exact: true }).press("Tab");
  await expect(white.getByLabel("Temperature", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.getByRole("button", { name: "Start game" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await white.getByLabel("Temperature", { exact: true }).fill("0.4");
  await black.getByText("Advanced parameters", { exact: true }).click();
  const tokens = black.getByLabel("Maximum output tokens", { exact: true });
  const start = page.getByRole("button", { name: "Start game" });
  await tokens.fill("3");
  await tokens.press("Tab");
  await expect(tokens).toHaveAccessibleDescription("Enter a whole number from 16 to 4096.");
  await expect(start).toBeDisabled();
  await expect(start).toHaveAccessibleDescription("Black needs 16–4096 output tokens.");
  await start.scrollIntoViewIfNeeded();
  await captureIllustration(page, testInfo, "setup-output-limit.png", { scale: "css" });
  await tokens.fill("512");
  await tokens.press("Tab");
  await expect(page.getByRole("button", { name: "Start game" })).toHaveAttribute(
    "aria-disabled",
    "false",
  );
  expect((await new AxeBuilder({ page }).include("#arena-setup").analyze()).violations).toEqual([]);
  await captureIllustration(page, testInfo, "setup-ready.png", { fullPage: true });
  await expectPrivate();
  expect(turns()).toHaveLength(0);
  const { details: game } = await submitGame(page);
  const gamePath = "/games/" + game.snapshot.gameId;
  await expect(page).toHaveURL(WEB_ORIGIN + gamePath);
  await expect(page.getByRole("grid", { name: "Chessboard" })).toBeVisible();
  expect(game.configuration?.seats).toMatchObject({
    white: { provider: "openai", modelId: "fixture/model-a", parameters: { temperature: 0.4 } },
    black: { provider: "openai", modelId: "fixture/model-a", parameters: { maxOutputTokens: 512 } },
  });
  expect([whiteKey, blackKey].some((key) => JSON.stringify(game).includes(key))).toBe(false);
  await expect.poll(turns).toHaveLength(1);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  await expectPrivate();
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Return to game" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByLabel("API key", { exact: true })).toHaveCount(0);
  await page.goto("/rooms");
  const returnToGame = page.getByRole("link", { name: "Return to game", exact: true });
  await expect(returnToGame).toBeInViewport({ ratio: 1 });
  await returnToGame.press("Enter");
  await expect(page).toHaveURL(WEB_ORIGIN + gamePath);
  await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
  expect(turns()).toHaveLength(1);
  expect(posts.filter((post) => post.white || post.black)).toEqual([
    { path: "/providers/models", white: true, black: false },
    { path: "/providers/models", white: false, black: true },
    { path: gamePath + "/ai-turn", white: true, black: false },
  ]);
  await expectPrivate();
});

test("setup keeps key rejection and empty discovery recoverable and clears page-memory fields", async ({
  page,
}) => {
  await page.goto("/");
  const white = page.getByRole("group", { name: "White", exact: true });
  await expect(white.getByLabel("Provider", { exact: true })).toHaveAttribute(
    "aria-disabled",
    "false",
  );
  await white.getByLabel("API key", { exact: true }).fill("rejected-fixture");
  await white.getByRole("button", { name: "Load models", exact: true }).click();
  await expect(
    white.getByText("This key is unavailable or was rejected. Update it and retry."),
  ).toBeVisible();
  await expect(white.getByLabel("API key", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await white.getByLabel("API key", { exact: true }).fill("empty-fixture");
  await white.getByRole("button", { name: "Load models", exact: true }).click();
  await expect(white.getByText(/No models are available/)).toBeVisible();
  await configure(page, "Black");
  await white.getByLabel("Provider", { exact: true }).selectOption("google");
  await expect(white.getByLabel("API key", { exact: true })).toHaveValue("");
  await page.reload();
  await expect(
    page.getByRole("group", { name: "Black", exact: true }).getByLabel("API key", { exact: true }),
  ).toHaveValue("");
  await expect(page.getByRole("button", { name: "Start game" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("setup ignores an existing Sandbox and explicit game URLs preserve the return path", async ({
  page,
}) => {
  const game = await startSandbox(page, false);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Set up a game" })).toBeVisible();
  await expect(page.getByLabel("Game mode")).toHaveAttribute("aria-disabled", "false");
  await expect(page.getByRole("button", { name: "Return to game" })).toHaveCount(0);
  await page.goto("/rooms");
  await expect(
    page.getByRole("heading", { name: "Private human game", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Return to game" })).toHaveCount(0);
  await page.goto("/games/" + game.gameId);
  await expect(page.getByRole("link", { name: "Return to Sandbox" })).toHaveAttribute(
    "href",
    `/sandbox/games/${game.gameId}`,
  );
});

test("setup reflows at all reference widths with expanded text, long names and visible keyboard focus", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.goto("/");
  const white = await configure(page, "White", { search: "fixture/long" });
  const black = await configure(page, "Black", { search: "fixture/long" });
  await white.getByText("Advanced parameters", { exact: true }).click();
  await black.getByText("Advanced parameters", { exact: true }).click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  const lastParameter = page
    .getByRole("group", { name: /^Black/ })
    .getByRole("textbox", { name: /^Maximum output tokens/ });
  const start = page.getByRole("button", { name: /^Start game/ });
  await lastParameter.fill("3");
  await lastParameter.press("Tab");
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const expanded of [false, true]) {
      await setPseudoLocalization(page, expanded);
      await page.evaluate((large) => {
        document.documentElement.style.fontSize = large ? "200%" : "100%";
      }, expanded);
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
        .toBeLessThanOrEqual(1);
      for (const select of await page.locator("select").all()) {
        await expectSelectArrowSpacing(select);
      }
      await expectUnbrokenWords(page.locator("button, summary, legend"));
      await lastParameter.evaluate((input) => {
        input.scrollIntoView({ block: "end" });
        input.focus({ preventScroll: true });
      });
      await expect(lastParameter).toBeInViewport();
      await expect(start).not.toBeInViewport();
      await page.keyboard.press("Tab");
      await expect(start).toBeFocused();
      await expect(start).toBeInViewport();
      expect(await start.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe(
        "none",
      );
      const whiteBox = await page.getByRole("group", { name: /^White/ }).boundingBox();
      const blackBox = await page.getByRole("group", { name: /^Black/ }).boundingBox();
      expect(whiteBox && blackBox && Math.abs(whiteBox.width - blackBox.width)).toBeLessThanOrEqual(
        1,
      );
    }
  }
  await setPseudoLocalization(page, false);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "100%";
  });
  await page.setViewportSize(
    !testInfo.project.use.isMobile ? { width: 1440, height: 1080 } : { width: 390, height: 844 },
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await captureIllustration(page, testInfo, "setup-layout.png", { fullPage: true });
});
