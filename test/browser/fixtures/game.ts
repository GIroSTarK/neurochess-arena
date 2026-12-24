import {
  gameDetailsSchema,
  type GameSnapshot,
  gameSnapshotSchema,
  moveCommandSchema,
} from "@neurochess/contracts";
import { expect, type Locator, type Page, type Response } from "@playwright/test";

import { API_ORIGIN } from "../environment";

export async function activate(locator: Locator, touch: boolean) {
  if (touch) await locator.tap();
  else await locator.click();
}

export function square(page: Page, coordinate: string): Locator {
  return page.locator('[data-square="' + coordinate + '"]');
}

export async function submitGame(page: Page) {
  const creation = page.waitForResponse(
    (response) =>
      response.url() === API_ORIGIN + "/games" && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Start game", exact: true }).click();
  const response = await creation;
  expect(response.status(), "Game creation must return HTTP 201").toBe(201);
  const body: unknown = await response.json().catch(() => undefined);
  const details = gameDetailsSchema.safeParse(body);
  if (!details.success) throw new Error("Game creation returned invalid game details");
  return { response, details: details.data };
}

export async function startSandbox(page: Page, touch: boolean): Promise<GameSnapshot> {
  await page.goto("/sandbox");
  await expect(page).toHaveTitle("Development sandbox · Neurochess Arena");
  await expect(page.getByRole("heading", { name: "Sandbox" })).toBeVisible();
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
  const start = page.getByRole("button", { name: "Start sandbox", exact: true });
  await expect(start).toBeEnabled();
  const response = page.waitForResponse(
    (response) =>
      response.url() === API_ORIGIN + "/sandbox/games" && response.request().method() === "POST",
  );
  await activate(start, touch);
  const creation = await response;
  expect(creation.status()).toBe(201);
  const snapshot = gameSnapshotSchema.parse(await creation.json());
  await expect(page.getByRole("grid", { name: "Chessboard" })).toBeVisible();
  expect(snapshot.moves).toEqual([]);
  expect(snapshot.state).toBe("active");
  return snapshot;
}

export async function acceptedMove(
  response: Response,
  previous: GameSnapshot,
  move: string,
  page: Page,
) {
  expect(response.status()).toBe(200);
  const command = moveCommandSchema.parse(response.request().postDataJSON());
  expect(command).toMatchObject({
    expectedVersion: previous.version,
    gameId: previous.gameId,
    move,
  });
  const accepted = gameSnapshotSchema.parse(await response.json());
  expect(accepted.gameId).toBe(previous.gameId);
  expect(accepted.version).toBeGreaterThan(previous.version);
  expect(accepted.moves.at(-1)?.uci).toBe(move);
  // A route-loading status can briefly coexist with the move announcement.
  await expect(
    page.getByRole("status").filter({ hasText: accepted.moves.at(-1)!.san }),
  ).toHaveCount(1);
  return accepted;
}

export async function playMove(
  page: Page,
  previous: GameSnapshot,
  move: string,
  touch: boolean,
): Promise<GameSnapshot> {
  expect(previous.legalMoves).toContain(move);
  await expect(page.getByRole("grid", { name: "Chessboard" })).toHaveAttribute(
    "aria-readonly",
    "false",
  );
  await activate(square(page, move.slice(0, 2)), touch);
  const response = page.waitForResponse(
    (response) =>
      response.url() === API_ORIGIN + "/games/" + previous.gameId + "/moves" &&
      response.request().method() === "POST",
  );
  await activate(square(page, move.slice(2, 4)), touch);
  if (move.length === 5) {
    const names: Record<string, string> = { q: "Queen", r: "Rook", b: "Bishop", n: "Knight" };
    const piece = names[move[4] ?? ""];
    if (!piece) throw new Error("Unknown promotion piece in " + move);
    await activate(
      page.getByRole("dialog").getByRole("button", { name: "Promote to " + piece }),
      touch,
    );
  }
  return acceptedMove(await response, previous, move, page);
}

export async function readSnapshot(page: Page, gameId: string): Promise<GameSnapshot> {
  const response = await page.request.get(API_ORIGIN + "/games/" + gameId);
  expect(response.status()).toBe(200);
  return gameSnapshotSchema.parse(await response.json());
}
