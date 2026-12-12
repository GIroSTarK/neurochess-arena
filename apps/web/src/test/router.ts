import type { createMemoryRouter } from "react-router";

export async function waitForRouterInitialization(router: ReturnType<typeof createMemoryRouter>) {
  if (router.state.initialized) return;

  const ready = Promise.withResolvers<void>();
  const unsubscribe = router.subscribe((state) => {
    if (state.initialized) ready.resolve();
  });
  const timeout = setTimeout(
    () => ready.reject(new Error("Router initialization timed out")),
    1000,
  );
  try {
    await ready.promise;
  } finally {
    clearTimeout(timeout);
    unsubscribe();
  }
}
