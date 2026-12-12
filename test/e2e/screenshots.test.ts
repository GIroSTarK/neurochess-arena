import type { Page, TestInfo } from "@playwright/test";
import { expect, it, vi } from "vitest";

import { captureIllustration } from "./screenshots";

it.each([undefined, "0", "true"])(
  "skips illustrative screenshots for E2E_SCREENSHOTS=%s",
  async (value) => {
    vi.stubEnv("E2E_SCREENSHOTS", value);
    const screenshot = vi.fn<Page["screenshot"]>();
    const outputPath = vi.fn<TestInfo["outputPath"]>();
    await captureIllustration({ screenshot }, { outputPath }, "illustration.png");
    expect(outputPath).not.toHaveBeenCalled();
    expect(screenshot).not.toHaveBeenCalled();
  },
);

it("preserves capture options and reports errors when screenshots are requested", async () => {
  vi.stubEnv("E2E_SCREENSHOTS", "1");
  const options = { fullPage: true, scale: "css" } as const;
  const outputPath = (name: string) => "results/" + name;
  const screenshot = vi.fn<Page["screenshot"]>().mockRejectedValue(new Error("capture failed"));
  await expect(
    captureIllustration({ screenshot }, { outputPath }, "illustration.png", options),
  ).rejects.toThrow("capture failed");
  expect(screenshot).toHaveBeenCalledExactlyOnceWith({
    ...options,
    path: "results/illustration.png",
  });
});
