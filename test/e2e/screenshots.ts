import type { Locator, Page, PageScreenshotOptions, TestInfo } from "@playwright/test";

export async function captureIllustration(
  target: Pick<Page | Locator, "screenshot">,
  info: Pick<TestInfo, "outputPath">,
  filename: string,
  options: Omit<PageScreenshotOptions, "path"> = {},
) {
  if (process.env.E2E_SCREENSHOTS !== "1") return;
  await target.screenshot({ ...options, path: info.outputPath(filename) });
}
