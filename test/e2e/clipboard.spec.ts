import { expect, test } from "../browser/fixtures/playwright";

import { expectClipboardCopy } from "./clipboard";

test("clipboard assertion failures do not disclose copied or expected private text", async ({
  page,
  browserName,
}) => {
  // Native clipboard writes need a secure origin. Playwright serves this document without loading Arena.
  const url = "https://clipboard.test/";
  await page.route(url, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="en"><title>Clipboard test</title><body><button>Copy clipboard fixture</button></body></html>',
    }),
  );
  await page.goto(url);
  const button = page.getByRole("button", { name: "Copy clipboard fixture", exact: true });
  await button.evaluate((element) => {
    element.addEventListener("click", () => {
      void navigator.clipboard.writeText("actual-private-clipboard-fixture");
    });
  });
  let diagnostic = "";
  try {
    await expectClipboardCopy(page, button, "expected-private-clipboard-fixture", browserName);
  } catch (error) {
    diagnostic = error instanceof Error ? error.message : "";
  }
  expect(
    await page.evaluate(
      () => Reflect.get(window, "acceptedClipboardWrite") === "actual-private-clipboard-fixture",
    ),
  ).toBe(true);
  expect(diagnostic.length > 0).toBe(true);
  expect(diagnostic.includes("private-clipboard-fixture")).toBe(false);
});
