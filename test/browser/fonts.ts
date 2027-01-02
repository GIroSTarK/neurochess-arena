import { expect, type Page } from "@playwright/test";

export async function expectOnlyManrope(page: Page) {
  const families = await page.evaluate(async () => {
    await document.fonts.ready;

    return Array.from(document.fonts)
      .filter((font) => font.status === "loaded")
      .map((font) => font.family);
  });
  expect([...new Set(families)]).toEqual(["Manrope Variable"]);
}
