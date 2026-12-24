import AxeBuilder from "@axe-core/playwright";
import { credentialListResponseSchema, type ProviderCredentialSource } from "@neurochess/contracts";
import { providerCredentials } from "@neurochess/database";
import { and, eq } from "drizzle-orm";

import { API_ORIGIN, WEB_ORIGIN } from "../browser/environment";
import { accountWriteHeaders, createAccount } from "../browser/fixtures/accounts";
import { readSnapshot } from "../browser/fixtures/game";
import { expect, test } from "../browser/fixtures/playwright";
import { integrationDatabase } from "../database";

import {
  configureCredential,
  saveCredential,
  startCredentialGame,
  startPausedCredentialGame,
} from "./credential-helpers";
import { observeCredentialPrivacy } from "./credential-privacy";
import { expectDialogPlacement } from "./dialog-layout";
import { captureIllustration } from "./screenshots";
import { setPseudoLocalization } from "./text-layout";

test("saved-key corrections keep the provider and label through an unconfirmed save", async ({
  page,
  expectedCredentialSaveFailures,
}, testInfo) => {
  await createAccount(page.request);
  if (page.viewportSize()?.width === 1440) await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/account/credentials");
  const label = page.getByLabel("Label", { exact: true });
  const key = page.getByLabel("API key", { exact: true });
  const consent = page.getByRole("checkbox");
  const save = page.getByRole("button", { name: "Save key", exact: true });
  const provider = page.getByLabel("Provider", { exact: true });
  await provider.selectOption("anthropic");
  await consent.check();
  await save.click();
  await expect(label).toBeFocused();
  await expect(label).toHaveAccessibleDescription("Enter a label for this key.");
  await expect(key).toHaveAccessibleDescription("Enter an API key without spaces or line breaks.");
  await captureIllustration(page, testInfo, "saved-key-validation.png", {
    fullPage: true,
    scale: "css",
  });
  await label.fill("Comparison budget");
  await save.click();
  await expect(key).toBeFocused();
  await key.fill("first-fixture-1234");
  expectedCredentialSaveFailures.add(page);
  const ids: string[] = [];
  await page.route(API_ORIGIN + "/credentials", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const { credentialId } = route.request().postDataJSON() as { credentialId: string };
    ids.push(credentialId);
    if (ids.length > 1) return route.continue();
    await route.fulfill({
      status: 503,
      json: { code: "CREDENTIAL_UNAVAILABLE", message: "Unavailable", requestId: "fixture" },
    });
  });
  await save.click();
  await expect(page.getByRole("alert")).toContainText("We couldn’t confirm the save.");
  await expect(provider).toHaveValue("anthropic");
  await expect(label).toHaveValue("Comparison budget");
  await expect(key).toHaveValue("");
  await expect(consent).not.toBeChecked();
  await captureIllustration(page, testInfo, "saved-key-unconfirmed.png", {
    fullPage: true,
    scale: "css",
  });
  await key.fill("second-fixture-5678");
  await expect(save).toBeDisabled();
  await consent.check();
  await save.click();
  await expect(
    page.getByRole("button", { name: "Revoke Anthropic key Comparison budget · Ends in 5678" }),
  ).toBeVisible();
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);
  expect(expectedCredentialSaveFailures.has(page)).toBe(false);
});

test("profile and saved keys return to History when opened from History", async ({ page }) => {
  const account = await createAccount(page.request);
  await page.goto("/history");
  for (const name of [account.username, "Provider keys"]) {
    await page.getByRole("link", { name, exact: true }).click();
    const back = page.getByRole("link", { name: "Return to History", exact: true });
    await expect(back).toHaveAttribute("href", "/history");
    await back.press("Enter");
    await expect(page.getByRole("heading", { name: "Private game history" })).toBeVisible();
  }
});

test("a same-page link reconciles a saved key after its acknowledgement is canceled", async ({
  page,
}) => {
  await createAccount(page.request);
  const committed = Promise.withResolvers<void>();
  const acknowledgement = Promise.withResolvers<void>();
  let writes = 0;
  await page.route(API_ORIGIN + "/credentials", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    writes++;
    const response = await route.fetch();
    committed.resolve();
    await acknowledgement.promise;
    await route.fulfill({ response }).catch(() => undefined);
  });
  await page.goto("/account/credentials?returnTo=%2Fhistory");
  await page.reload();
  await expect(page.getByRole("link", { name: "Return to History" })).toHaveAttribute(
    "href",
    "/history",
  );
  await page.getByLabel("Label", { exact: true }).fill("Canceled acknowledgement");
  await page.getByLabel("API key", { exact: true }).fill("same-page-fixture-1234");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Save key", exact: true }).click();
  await committed.promise;
  try {
    await page.getByRole("link", { name: "Provider keys", exact: true }).click();
    await expect(page.getByText(/Key saved/)).toBeVisible();
    await expect(page.getByText("Canceled acknowledgement", { exact: true })).toBeVisible();
    expect(writes).toBe(1);
  } finally {
    acknowledgement.resolve();
  }
});

for (const combination of ["raw/raw", "saved/saved", "mixed"] as const) {
  test(`account AI seats use ${combination} sources and recover only after explicit selection`, async ({
    page,
  }, testInfo) => {
    await createAccount(page.request);
    const whiteKey = "white-fixture-1234";
    const blackKey = "black-fixture-5678";
    const privateValues = observeCredentialPrivacy(page, [whiteKey, blackKey]);
    const operations: ProviderCredentialSource[] = [];
    const turns: ProviderCredentialSource[] = [];
    let exposed = false;
    let inspectResponses = true;
    const responseChecks: Promise<void>[] = [];
    page.on("request", (request) => {
      if (/\/(models|ai-turn)$/.test(new URL(request.url()).pathname)) {
        const body = request.postDataJSON() as ProviderCredentialSource;
        operations.push(body);
        if (request.url().endsWith("/ai-turn")) turns.push(body);
      }
    });
    // Navigation and app aborts can cancel or discard a response body before the
    // browser exposes it, so inspect each API body before the page receives it.
    await page.route(API_ORIGIN + "/**", (route) => {
      if (!inspectResponses || route.request().url().includes("/api/auth/")) {
        return route.fallback();
      }
      const check = route.fetch().then(async (response) => {
        const text = await response.text();
        if ([whiteKey, blackKey].some((key) => text.includes(key))) exposed = true;
        await route.fulfill({ response });
      });
      responseChecks.push(check);
      return check;
    });
    await page.goto("/account/credentials");
    const white =
      combination === "raw/raw" ? null : await saveCredential(page, "White saved", whiteKey);
    const black =
      combination !== "saved/saved"
        ? null
        : await saveCredential(page, "Black saved", blackKey, "anthropic");
    await page.goto("/");
    await configureCredential(
      page,
      "White",
      white ? { credentialId: white.credentialId } : { apiKey: whiteKey },
    );
    await configureCredential(
      page,
      "Black",
      black ? { credentialId: black.credentialId } : { apiKey: blackKey },
      "anthropic",
    );
    const game = await startPausedCredentialGame(page);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
    const before = await readSnapshot(page, game.snapshot.gameId);
    const count = turns.length;
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Restore keys", exact: true }).click();
    for (const [color, provider, saved, key] of [
      ["White", "OpenAI", white, whiteKey],
      ["Black", "Anthropic", black, blackKey],
    ] as const) {
      const source = page.getByLabel(`${color} · ${provider} · Credential source`, { exact: true });
      await expect(source).toHaveValue("session");
      await expect(
        page.getByLabel(`${color} · ${provider} · API key`, { exact: true }),
      ).toHaveValue("");
      if (saved) {
        await source.selectOption(saved.credentialId);
      } else {
        const input = page.getByLabel(`${color} · ${provider} · API key`, { exact: true });
        if (combination === "mixed") {
          await input.fill("invalid fixture");
          await input.press("Tab");
          const resume = page.getByRole("button", { name: "Resume game", exact: true });
          await expect(resume).toBeDisabled();
          await expect(resume).toHaveAccessibleDescription(/Black.*without spaces or line breaks/);
          await resume.focus();
          await captureIllustration(page, testInfo, "mixed-recovery-key-format.png", {
            scale: "css",
          });
        }
        await input.fill(key);
      }
    }
    await page.getByRole("button", { name: "Keep paused", exact: true }).click();
    await page.getByRole("button", { name: "Restore keys", exact: true }).click();
    await expect(page.getByLabel("White · OpenAI · Credential source")).toHaveValue(
      white?.credentialId ?? "session",
    );
    await expect(page.getByLabel("Black · Anthropic · Credential source")).toHaveValue(
      black?.credentialId ?? "session",
    );
    await page.keyboard.press("Escape");
    expect(turns).toHaveLength(count);
    expect((await readSnapshot(page, game.snapshot.gameId)).state).toBe("paused");
    const step = page.getByRole("button", { name: "Next move", exact: true });
    for (let index = 1; index <= 2; index++) {
      await expect(step).toHaveAttribute("aria-disabled", "false");
      await step.click();
      await expect
        .poll(async () => (await readSnapshot(page, game.snapshot.gameId)).moves.length)
        .toBe(before.moves.length + index);
    }
    expect(
      turns
        .slice(count)
        .map((body) => ("credentialId" in body ? body.credentialId : body.apiKey))
        .sort(),
    ).toEqual([white?.credentialId ?? whiteKey, black?.credentialId ?? blackKey].sort());
    for (const body of operations) {
      expect("credentialId" in body !== "apiKey" in body).toBe(true);
      if (white) expect("apiKey" in body && body.apiKey === whiteKey).toBe(false);
      if (black) expect("apiKey" in body && body.apiKey === blackKey).toBe(false);
    }
    await privateValues();
    // Removing interception can continue another request while its handler still awaits fulfillment.
    inspectResponses = false;
    const results = await Promise.allSettled(responseChecks);
    await page.unrouteAll({ behavior: "wait" });
    const failedChecks = results.filter((result) => result.status === "rejected").length;
    expect({ exposed, failedChecks }).toEqual({ exposed: false, failedChecks: 0 });
    await captureIllustration(page, testInfo, `credentials-${combination.replace("/", "-")}.png`, {
      fullPage: true,
    });
  });
}

for (const human of ["white", "black"] as const) {
  test(`a ${human} human recovers with only the opposing saved AI credential`, async ({ page }) => {
    await createAccount(page.request);
    await page.goto("/account/credentials");
    const saved = await saveCredential(page, "Opponent key", "opponent-fixture-1234", "google");
    await page.goto("/");
    await expect(page.getByLabel("Game mode")).toHaveAttribute("aria-disabled", "false");
    await page.getByLabel("Game mode").selectOption("ai_vs_human");
    await page.getByLabel("Your color").selectOption(human);
    const ai = human === "white" ? "Black" : "White";
    await configureCredential(page, ai, { credentialId: saved.credentialId }, "google");
    const game = await startCredentialGame(page);
    if (human === "black") {
      await expect(page.getByRole("grid")).toHaveAttribute("aria-readonly", "false");
    }
    await page.reload();
    await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Restore keys", exact: true }).click();
    await expect(page.getByLabel(/Credential source/)).toHaveCount(1);
    const key = page.getByLabel(`${ai} · Google · API key`, { exact: true });
    const resume = page.getByRole("button", { name: "Resume game", exact: true });
    await key.fill("invalid fixture");
    await key.press("Tab");
    await expect(key).toHaveAttribute("aria-invalid", "true");
    await expect(resume).toHaveAccessibleDescription(
      `${ai}: Enter an API key without spaces or line breaks.`,
    );
    await page.getByLabel(`${ai} · Google · Credential source`).selectOption(saved.credentialId);
    await expect(key).toHaveCount(0);
    await expect(resume).toBeEnabled();
    await expect(resume).not.toHaveAccessibleDescription(/without spaces/);
    expect((await readSnapshot(page, game.snapshot.gameId)).state).toBe("paused");
    await resume.click();
    await expect(page.getByRole("grid")).toHaveAttribute("aria-readonly", "false");
    const [from, to] = human === "white" ? ["f2", "f3"] : ["e7", "e5"];
    await page.locator(`[data-square="${from}"]`).click();
    await page.locator(`[data-square="${to}"]`).click();
    await expect
      .poll(async () => (await readSnapshot(page, game.snapshot.gameId)).moves.length)
      .toBe(human === "white" ? 2 : 3);
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await page.getByRole("button", { name: "Stop game", exact: true }).click();
    await page.getByRole("button", { name: "Set up a rematch", exact: true }).click();
    const seat = page.getByRole("group", { name: ai, exact: true });
    await expect(seat.getByLabel("Credential source")).toHaveValue("session");
    await expect(seat.getByLabel("API key", { exact: true })).toHaveValue("");
    const persisted = await page.evaluate(() =>
      JSON.stringify([location.href, history.state, localStorage, sessionStorage]),
    );
    expect(persisted.includes(saved.credentialId)).toBe(false);
    await seat.getByLabel("Credential source").selectOption(saved.credentialId);
    await expect(page.getByRole("button", { name: "Start game", exact: true })).toBeDisabled();
    await seat.getByRole("button", { name: "Load models", exact: true }).click();
    await expect(page.getByRole("button", { name: "Start game", exact: true })).toBeEnabled();
    const rematch = await startCredentialGame(page);
    expect(rematch.configuration).toEqual(game.configuration);
    expect(rematch.snapshot.gameId).not.toBe(game.snapshot.gameId);
  });
}

test("settings confirms individual revoke and clear-all, and revocation removes an in-use setup selection", async ({
  page,
  context,
}, testInfo) => {
  await createAccount(page.request);
  await page.goto("/account/credentials");
  const first = await saveCredential(page, "Match budget", "first-fixture-1234");
  await saveCredential(page, "Match budget", "second-fixture-5678", "anthropic");
  const settings = await context.newPage();
  try {
    if (settings.viewportSize()?.width === 1440) {
      await settings.setViewportSize({ width: 1440, height: 900 });
    }
    await settings.goto(WEB_ORIGIN + "/account/credentials");
    await page.goto("/");
    await configureCredential(page, "White", { credentialId: first.credentialId });
    const firstTrigger = settings.getByRole("button", {
      name: "Revoke OpenAI key Match budget · Ends in 1234",
    });
    const secondTrigger = settings.getByRole("button", {
      name: "Revoke Anthropic key Match budget · Ends in 5678",
    });
    await secondTrigger.click();
    let dialog = settings.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expectDialogPlacement(dialog);
    await expect(dialog).toHaveAccessibleDescription(/Anthropic.*Match budget.*Ends in 5678/);
    await captureIllustration(settings, testInfo, "duplicate-label-revoke.png", { scale: "css" });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(secondTrigger).toBeFocused();
    await firstTrigger.click();
    dialog = settings.getByRole("dialog");
    await expect(dialog).toHaveAccessibleDescription(/OpenAI.*Match budget.*Ends in 1234/);
    await dialog.getByRole("button", { name: "Revoke key", exact: true }).click();
    await expect(firstTrigger).toHaveCount(0);
    await expect(secondTrigger).toBeVisible();
    const seat = page.getByRole("group", { name: "White", exact: true });
    await expect(seat.getByLabel("Credential source")).toHaveValue("session");
    await expect(seat.getByLabel("API key", { exact: true })).toHaveValue("");
    await expect(seat.getByRole("combobox", { name: "Model", exact: true })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await settings.getByRole("button", { name: "Clear all saved keys", exact: true }).click();
    await expect(
      settings.getByRole("dialog").getByRole("button", { name: "Cancel" }),
    ).toBeFocused();
    await settings
      .getByRole("dialog")
      .getByRole("button", { name: "Clear all saved keys", exact: true })
      .click();
    await expect(settings.getByText(/No saved keys yet/)).toBeVisible();
    const response = await settings.request.get(API_ORIGIN + "/credentials");
    expect(credentialListResponseSchema.parse(await response.json()).credentials).toEqual([]);
    await captureIllustration(settings, testInfo, "credential-settings.png", { fullPage: true });
    expect((await new AxeBuilder({ page: settings }).analyze()).violations).toEqual([]);
  } finally {
    await settings.close();
  }
});

for (const failure of ["deleted", "undecryptable", "rejected"] as const) {
  test(`a ${failure} saved key pauses and permits explicit session-key recovery`, async ({
    page,
  }) => {
    await createAccount(page.request);
    await page.goto("/account/credentials");
    const saved = await saveCredential(
      page,
      "Opponent saved",
      failure === "rejected" ? "expired-fixture" : "match-fixture",
    );
    await page.goto("/");
    await expect(page.getByLabel("Game mode")).toHaveAttribute("aria-disabled", "false");
    await page.getByLabel("Game mode").selectOption("ai_vs_human");
    await configureCredential(page, "Black", { credentialId: saved.credentialId });
    const game = await startCredentialGame(page);
    if (failure === "deleted") {
      expect(
        (
          await page.request.post(API_ORIGIN + "/credentials/revoke", {
            headers: await accountWriteHeaders(page.request),
            data: { credentialId: saved.credentialId },
          })
        ).ok(),
      ).toBe(true);
    } else if (failure === "undecryptable") {
      const identity = (await (
        await page.request.get(API_ORIGIN + "/api/auth/get-session")
      ).json()) as { user: { id: string } };
      const database = integrationDatabase();
      try {
        const rows = await database.db
          .update(providerCredentials)
          .set({ keyId: "unavailable-fixture" })
          .where(
            and(
              eq(providerCredentials.id, saved.credentialId),
              eq(providerCredentials.userId, identity.user.id),
            ),
          )
          .returning({ id: providerCredentials.id });
        expect(rows).toHaveLength(1);
      } finally {
        await database.close();
      }
    }
    await expect(page.getByRole("grid")).toHaveAttribute("aria-readonly", "false");
    await page.locator('[data-square="f2"]').click();
    await page.locator('[data-square="f3"]').click();
    await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
    await expect(page.getByText(/This key is unavailable or was rejected/).first()).toBeVisible();
    await page.getByRole("button", { name: "Restore keys", exact: true }).click();
    const source = page.getByLabel("Black · OpenAI · Credential source");
    await source.selectOption("session");
    await page.getByLabel("Black · OpenAI · API key", { exact: true }).fill("replacement-fixture");
    expect((await readSnapshot(page, game.snapshot.gameId)).moves).toHaveLength(1);
    await page.getByRole("button", { name: "Keep paused", exact: true }).click();
    await page.getByRole("button", { name: "Next move", exact: true }).click();
    await expect
      .poll(async () => (await readSnapshot(page, game.snapshot.gameId)).moves.length)
      .toBe(2);
    expect((await readSnapshot(page, game.snapshot.gameId)).state).toBe("paused");
  });
}

test("account switching clears saved selections and raw keys and fences delayed discovery", async ({
  page,
  context,
  newContext,
}) => {
  const savedKey = "first-account-fixture-1234";
  const sessionKey = "old-page-fixture";
  const privateValues = observeCredentialPrivacy(page, [savedKey, sessionKey]);
  const otherContext = await newContext();
  const otherPage = await otherContext.newPage();
  let second: Awaited<ReturnType<typeof createAccount>>;
  try {
    second = await createAccount(otherPage.request);
  } finally {
    await otherContext.close();
  }
  await createAccount(page.request);
  await page.goto("/account/credentials");
  const saved = await saveCredential(page, "Only first account", savedKey);
  await page.goto("/");
  const white = page.getByRole("group", { name: "White", exact: true });
  await expect(white.getByLabel("Credential source")).toHaveAttribute("aria-disabled", "false");
  await white.getByLabel("Credential source").selectOption(saved.credentialId);
  await page
    .getByRole("group", { name: "Black", exact: true })
    .getByLabel("API key", { exact: true })
    .fill(sessionKey);
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(API_ORIGIN + "/providers/models", async (route) => {
    const response = await route.fetch();
    held.resolve();
    await release.promise;
    await route.fulfill({ response }).catch(() => undefined);
  });
  const switching = await context.newPage();
  try {
    await white.getByRole("button", { name: "Load models", exact: true }).click();
    await held.promise;
    await privateValues();
    await switching.goto(WEB_ORIGIN + "/auth/sign-in");
    await switching.getByLabel("Email", { exact: true }).fill(second.email);
    await switching.getByLabel("Password", { exact: true }).fill(second.password);
    await switching.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("link", { name: second.username })).toBeVisible();
    release.resolve();
    await page.unrouteAll({ behavior: "wait" });
    await expect(white.getByLabel("Credential source")).toHaveValue("session");
    await expect(
      white.getByRole("option", { name: /Only first account/, includeHidden: true }),
    ).toHaveCount(0);
    await expect(white.getByRole("combobox", { name: "Model", exact: true })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(
      page
        .getByRole("group", { name: "Black", exact: true })
        .getByLabel("API key", { exact: true }),
    ).toHaveValue("");
    await privateValues();
    await switching.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Sign in to continue" })).toBeVisible();
    await privateValues();
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: "wait" });
    await switching.close();
  }
});

for (const dismiss of [false, true]) {
  test(`account switching clears ${dismiss ? "dismissed" : "open"} recovery fields without continuation`, async ({
    page,
    context,
    newContext,
    expectedGame404s,
  }) => {
    await createAccount(page.request);
    const other = await newContext();
    const second = await createAccount(other.request);
    await other.close();
    await page.goto("/account/credentials");
    const saved = await saveCredential(page, "Recovery saved", "saved-fixture", "anthropic");
    await page.goto("/");
    await configureCredential(page, "White", { apiKey: "slow-fixture" });
    await configureCredential(page, "Black", { credentialId: saved.credentialId }, "anthropic");
    const game = await startCredentialGame(page);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Game paused", exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole("button", { name: "Restore keys", exact: true }).click();
    let writes = 0;
    page.on("request", (request) => {
      if (/\/(lifecycle|ai-turn|moves)$/.test(request.url())) writes++;
    });
    const expectPrivate = observeCredentialPrivacy(page, ["recovery-switch-fixture"]);
    const input = page.getByLabel("White · OpenAI · API key", { exact: true });
    await input.fill("recovery-switch-fixture");
    await page.getByLabel("Black · Anthropic · Credential source").selectOption(saved.credentialId);
    if (dismiss) await page.getByRole("button", { name: "Keep paused", exact: true }).click();
    const switching = await context.newPage();
    try {
      expectedGame404s.set(page, new Set([`${API_ORIGIN}/games/${game.snapshot.gameId}/details`]));
      await switching.goto(WEB_ORIGIN + "/auth/sign-in");
      await switching.getByLabel("Email", { exact: true }).fill(second.email);
      await switching.getByLabel("Password", { exact: true }).fill(second.password);
      await switching.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page.getByRole("link", { name: second.username })).toBeVisible();
      await expect(input).toHaveCount(0);
      await expect(page.locator("dialog")).toHaveCount(0);
      await expect(page.getByRole("grid")).toHaveCount(0);
      await expect(
        page.getByRole("option", { name: /Recovery saved/, includeHidden: true }),
      ).toHaveCount(0);
      await expect.poll(() => expectedGame404s.get(page)?.size).toBe(0);
      expect(writes).toBe(0);
      await expectPrivate();
    } finally {
      await switching.close();
    }
  });
}

test("credential settings and selectors fit expanded text and remain keyboard accessible", async ({
  page,
}, testInfo) => {
  await createAccount(page.request);
  await page.goto("/account/credentials");
  await saveCredential(page, "A".repeat(64), "long-label-fixture-1234", "openrouter");
  const draftLabel = page.locator('input[name="label"]');
  const draftKey = page.locator('input[name="apiKey"]');
  const consent = page.getByRole("checkbox");
  await draftLabel.fill("Unsaved draft");
  await draftKey.fill("responsive-draft-fixture-5678");
  await consent.check();
  let saves = 0;
  page.on("request", (request) => {
    if (request.url() === API_ORIGIN + "/credentials" && request.method() === "POST") saves++;
  });
  await setPseudoLocalization(page, true);
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    const overflow = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("main *, header *")]
        .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1)
        .map((element) => ({
          tag: element.tagName,
          classes: element.className,
          right: element.getBoundingClientRect().right,
        })),
    );
    expect(overflow).toEqual([]);
    await expect(draftLabel).toHaveValue("Unsaved draft");
    await expect(draftKey).toHaveValue("responsive-draft-fixture-5678");
    await expect(consent).toBeChecked();
  }
  await setPseudoLocalization(page, false);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "";
  });
  const refreshed = page.waitForResponse(
    (response) =>
      response.url() === API_ORIGIN + "/credentials" && response.request().method() === "GET",
  );
  await page.getByRole("button", { name: "Refresh saved keys" }).click();
  await refreshed;
  await expect(draftLabel).toHaveValue("Unsaved draft");
  await expect(draftKey).toHaveValue("responsive-draft-fixture-5678");
  await expect(consent).toBeChecked();
  expect(saves).toBe(0);
  await page.getByLabel("Label", { exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("API key", { exact: true })).toBeFocused();
  await captureIllustration(page, testInfo, "credential-settings-expanded.png", { fullPage: true });
});
