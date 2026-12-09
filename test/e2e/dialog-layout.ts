import { expect, type Locator } from "@playwright/test";

export async function expectDialogPlacement(dialog: Locator) {
  await expect
    .poll(() =>
      dialog.evaluate((element) => {
        const { top, bottom } = element.getBoundingClientRect();
        if (window.innerWidth <= 480) {
          const viewport = window.visualViewport;
          const visibleBottom = viewport
            ? viewport.offsetTop + viewport.height
            : window.innerHeight;
          return Math.abs(bottom - visibleBottom);
        }
        return Math.abs(top - (window.innerHeight - bottom));
      }),
    )
    .toBeLessThanOrEqual(1);
}
