import {
  acceptedMove,
  playMove,
  readSnapshot,
  square,
  startSandbox,
} from "../browser/fixtures/game";
import { expect, test } from "../browser/fixtures/playwright";

import { expectRenderedContrast } from "./rendered-contrast";
import { captureIllustration } from "./screenshots";

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`accepted piece travel respects ${reducedMotion} motion and keeps square focus`, async ({
    page,
  }, info) => {
    const touch = Boolean(info.project.use.hasTouch);
    await page.setViewportSize(touch ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion });
    const initial = await startSandbox(page, touch);
    if (touch) await page.getByRole("button", { name: "Flip board" }).click();
    const board = page.getByRole("grid", { name: "Chessboard" });
    const from = square(page, "g1");
    const to = square(page, "f3");
    const animation = await board.evaluateHandle((grid) => {
      const observed = { travel: null as Animation | null };
      // Freeze the real transition at the accepted DOM update, independent of test-runner speed.
      const observer = new MutationObserver(() => {
        observer.disconnect();
        const [travel] = grid.getAnimations({ subtree: true });
        if (travel) {
          observed.travel = travel;
          travel.pause();
          travel.currentTime = 0;
        }
      });
      observer.observe(grid, { attributes: true, attributeFilter: ["data-fen"] });
      return observed;
    });
    await from.press("Enter");
    await to.focus();
    if (reducedMotion === "no-preference") {
      await captureIllustration(page, info, "before-knight-travel.png");
    }
    const response = page.waitForResponse((res) =>
      res.url().endsWith(`/games/${initial.gameId}/moves`),
    );
    await page.keyboard.press("Enter");
    await acceptedMove(await response, initial, "g1f3", page);
    await expect(to).toBeFocused();
    await expect(from).toHaveAttribute("data-last-move", "true");
    await expect(to).toHaveAttribute("data-last-move", "true");
    const piece = to.locator("[data-piece=white-n]");
    const center = (element: Element) => {
      const box = element.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const source = await from.evaluate(center);
    const destination = await to.evaluate(center);
    const duration = await animation.evaluate(
      ({ travel }) => travel?.effect?.getTiming().duration ?? 0,
    );
    if (reducedMotion === "no-preference") {
      expect(duration).toBe(180);
      const start = await piece.evaluate(center);
      expect(start.x).toBeCloseTo(source.x, 0);
      expect(start.y).toBeCloseTo(source.y, 0);
      await animation.evaluate(({ travel }) => {
        travel!.currentTime = 45;
      });
      const moving = await piece.evaluate(center);
      for (const axis of ["x", "y"] as const) {
        expect(moving[axis]).toBeGreaterThan(Math.min(source[axis], destination[axis]));
        expect(moving[axis]).toBeLessThan(Math.max(source[axis], destination[axis]));
      }
      await captureIllustration(page, info, "accepted-knight-travel.png");
      await animation.evaluate(({ travel }) => travel!.play());
      await animation.evaluate(({ travel }) => travel!.finished.then(() => undefined));
      // The transition can finish before React replaces the traveling SVG with the settled piece.
      await expect(to.locator("[data-travel-from]")).toHaveCount(0);
    } else {
      expect(duration).toBe(0);
    }
    const settled = await piece.evaluate(center);
    expect(settled.x).toBeCloseTo(destination.x, 0);
    expect(settled.y).toBeCloseTo(destination.y, 0);
    await expect(to).toBeFocused();
  });
}

for (const scenario of [
  {
    name: "castling",
    approach: ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "g8f6"],
    source: "e1",
    destination: "g1",
    keys: ["ArrowRight", "ArrowRight"],
    move: "e1g1",
    san: "O-O",
    pieces: [
      ["g1", "white-k"],
      ["f1", "white-r"],
    ],
    empty: ["e1", "h1"],
  },
  {
    name: "en passant",
    approach: ["e2e4", "a7a6", "e4e5", "d7d5"],
    source: "e5",
    destination: "d6",
    keys: ["ArrowLeft", "ArrowUp"],
    move: "e5d6",
    san: "exd6",
    pieces: [["d6", "white-p"]],
    empty: ["e5", "d5"],
  },
] as const) {
  test(`submits ${scenario.name} by keyboard and renders only the accepted piece changes`, async ({
    page,
  }, testInfo) => {
    const touch = Boolean(testInfo.project.use.hasTouch);
    let current = await startSandbox(page, touch);
    for (const move of scenario.approach) current = await playMove(page, current, move, touch);
    expect(current.legalMoves).toContain(scenario.move);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await square(page, scenario.source).focus();
    await page.keyboard.press("Space");
    await expect(square(page, scenario.source)).toHaveAttribute("data-selected", "true");
    await expect(square(page, scenario.destination)).toHaveAttribute(
      "data-target",
      scenario.name === "en passant" ? "capture" : "move",
    );
    if (scenario.name === "en passant") {
      await expect(square(page, scenario.destination)).toHaveAccessibleName(
        /Legal en passant capture/,
      );
    }
    await expectRenderedContrast(page);
    for (const key of scenario.keys) await page.keyboard.press(key);
    await expect(square(page, scenario.destination)).toBeFocused();
    const response = page.waitForResponse((response) =>
      response.url().endsWith("/games/" + current.gameId + "/moves"),
    );
    await page.keyboard.press("Enter");
    current = await acceptedMove(await response, current, scenario.move, page);
    await expect(square(page, scenario.destination)).toBeFocused();
    for (const [coordinate, piece] of scenario.pieces) {
      await expect(square(page, coordinate).locator(`[data-piece="${piece}"]`)).toHaveCount(1);
    }
    for (const coordinate of scenario.empty) {
      await expect(square(page, coordinate).locator("[data-piece]")).toHaveCount(0);
    }
    await expect(page.getByRole("region", { name: "Moves", exact: true })).toContainText(
      scenario.san,
    );
    await expect(page.getByRole("grid")).toHaveAttribute("data-fen", current.fen);
    expect(await readSnapshot(page, current.gameId)).toEqual(current);
    await expectRenderedContrast(page);
    await captureIllustration(
      page,
      testInfo,
      `keyboard-${scenario.name.replaceAll(" ", "-")}.png`,
      { fullPage: true },
    );
  });
}
