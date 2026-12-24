import { type MoveCommand, moveCommandSchema } from "@neurochess/contracts";

import { API_ORIGIN, WEB_ORIGIN } from "../browser/environment";
import { readSnapshot, square } from "../browser/fixtures/game";
import { expect, test } from "../browser/fixtures/playwright";
import { createRoom, joinRoom } from "../browser/fixtures/rooms";

test("a throttled room move waits for explicit retry with the same command", async ({
  page,
  newContext,
  expectedRateLimits,
}) => {
  await page.clock.install();
  const { gameId, invitation } = await createRoom(page, "White");
  const opponent = await (await newContext()).newPage();
  await joinRoom(opponent, invitation, gameId);
  await expect(page.getByRole("grid")).toHaveAttribute("aria-readonly", "false");
  const before = await readSnapshot(page, gameId);
  const url = `${API_ORIGIN}/games/${gameId}/moves`;
  const commands: MoveCommand[] = [];
  expectedRateLimits.set(page, new Set([url]));
  await page.route(url, async (route) => {
    commands.push(moveCommandSchema.parse(route.request().postDataJSON()));
    if (commands.length !== 1) return route.continue();
    await route.fulfill({
      status: 429,
      contentType: "application/json",
      headers: {
        "access-control-allow-origin": WEB_ORIGIN,
        "access-control-allow-credentials": "true",
        "access-control-expose-headers": "Retry-After",
        "retry-after": "2",
      },
      body: JSON.stringify({
        code: "RATE_LIMITED",
        message: "private-response-canary",
        requestId: "fixture",
      }),
    });
  });
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
  await square(page, "e2").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  const limited = page.getByText("Too many requests. Wait before retrying this action.");
  const retry = page.getByRole("button", { name: "Retry same move", exact: true });
  await expect(limited).toBeVisible();
  await expect(page.getByRole("grid")).toHaveAttribute("aria-readonly", "true");
  await expect(page.getByText("private-response-canary")).toHaveCount(0);
  expect(await readSnapshot(page, gameId)).toEqual(before);
  await page.clock.runFor(1_999);
  expect(commands).toHaveLength(1);
  await retry.click();
  await expect(limited).toBeVisible();
  await expect(retry).toHaveAttribute("aria-disabled", "false");
  await page.clock.runFor(1);
  await expect(limited).toBeVisible();
  await expect(retry).toHaveAttribute("aria-disabled", "false");
  await page.clock.runFor(100);
  expect(commands).toHaveLength(1);
  await retry.click();
  await expect.poll(() => commands.length).toBe(2);
  await page.clock.resume();
  expect(commands[1]).toEqual(commands[0]);
  await expect(opponent.getByRole("status")).toContainText("e4");
  expect((await readSnapshot(page, gameId)).moves.map((move) => move.uci)).toEqual(["e2e4"]);
});
