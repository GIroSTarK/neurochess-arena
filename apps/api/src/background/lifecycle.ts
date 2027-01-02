export function createPeriodicTask(options: {
  intervalMs: number;
  run(): Promise<void>;
  onFailure(): void;
}) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<void> | undefined;

  async function run() {
    try {
      await options.run();
    } catch {
      try {
        options.onFailure();
      } catch {
        // A failed logger must not reject startup or leave a timer rejection unhandled.
      }
    }
  }

  function tick() {
    running ??= run().finally(() => {
      running = undefined;
    });
  }

  return {
    async start() {
      if (!timer) {
        timer = setInterval(tick, options.intervalMs);
        timer.unref();
        tick();
      }

      await running;
    },
    stopScheduling() {
      clearInterval(timer);
      timer = undefined;
    },
    async drain() {
      await running;
    },
  };
}
