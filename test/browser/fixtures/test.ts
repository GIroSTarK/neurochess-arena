import { type BrowserContext, test as base } from "@playwright/test";

import { browserClientCookie } from "../environment";

export { expect } from "@playwright/test";

export const test = base.extend<{ newParticipant: () => Promise<BrowserContext> }>({
  context: async ({ context }, use) => {
    await context.addCookies([browserClientCookie()]);
    await use(context);
  },
  // Account setup and the first page must see the same client and login session.
  request: async ({ context }, use) => use(context.request),
  newParticipant: async ({ browser }, use) => {
    const contexts: BrowserContext[] = [];

    try {
      await use(async () => {
        const context = await browser.newContext();
        contexts.push(context);
        await context.addCookies([browserClientCookie()]);

        return context;
      });
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  },
});
