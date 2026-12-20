import { monitorEventLoopDelay, performance } from "node:perf_hooks";

import {
  type OperationCounter,
  operationCounterNames,
  type OperationGauge,
  operationGaugeNames,
  operationsSnapshotSchema,
  type OperationTiming,
  operationTimingNames,
  type ProviderFailure,
  type TimedOperationsSnapshot,
  timedOperationsSnapshotSchema,
  timingBoundsMs,
} from "@neurochess/contracts";

export function createOperations() {
  const counters = Object.fromEntries(operationCounterNames.map((key) => [key, 0])) as Record<
    OperationCounter,
    number
  >;
  const gauges = Object.fromEntries(operationGaugeNames.map((key) => [key, 0])) as Record<
    OperationGauge,
    number
  >;
  const started = performance.now();
  gauges.processStartedSeconds = Date.now() / 1000;
  let previousUtilization = performance.eventLoopUtilization();
  const timings = Object.fromEntries(
    operationTimingNames.map((name) => [
      name,
      { totalMs: 0, buckets: Array<number>(timingBoundsMs.length + 1).fill(0) },
    ]),
  ) as TimedOperationsSnapshot["timings"];
  let loop: ReturnType<typeof monitorEventLoopDelay> | undefined;
  let smtpPending = 0;
  let smtpFailures = 0;
  return {
    start() {
      loop = monitorEventLoopDelay({ resolution: 10 });
      loop.enable();
    },
    stop() {
      loop?.disable();
      loop = undefined;
    },
    duration(name: OperationTiming, ms: number) {
      if (!Object.hasOwn(timings, name) || !Number.isFinite(ms) || ms < 0) return;
      const series = timings[name];
      const bin = timingBoundsMs.findIndex((upper) => ms <= upper);
      const index = bin < 0 ? timingBoundsMs.length : bin;
      series.buckets[index] = Math.min(Number.MAX_SAFE_INTEGER, (series.buckets[index] ?? 0) + 1);
      series.totalMs = Math.min(Number.MAX_SAFE_INTEGER, series.totalMs + ms);
    },
    smtp(pending: number, failed = false) {
      if (Number.isSafeInteger(pending) && pending >= 0) smtpPending = pending;
      if (failed) smtpFailures = Math.min(Number.MAX_SAFE_INTEGER, smtpFailures + 1);
    },
    increment(name: OperationCounter, amount = 1) {
      if (!Object.hasOwn(counters, name) || !Number.isFinite(amount) || amount < 0) return;
      counters[name] = Math.min(Number.MAX_SAFE_INTEGER, counters[name] + amount);
    },
    gauge(name: OperationGauge, value: number) {
      if (!Object.hasOwn(gauges, name) || !Number.isFinite(value)) return;
      gauges[name] = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, value));
    },
    snapshot() {
      const current = performance.eventLoopUtilization();
      gauges.eventLoopUtilization = performance.eventLoopUtilization(
        current,
        previousUtilization,
      ).utilization;
      previousUtilization = current;
      gauges.uptimeSeconds = (performance.now() - started) / 1000;
      gauges.rssBytes = process.memoryUsage.rss();
      return operationsSnapshotSchema.parse({
        protocol: 1,
        counters: { ...counters },
        gauges: { ...gauges },
      });
    },
    timedSnapshot() {
      const { counters, gauges } = this.snapshot();
      const sample = timedOperationsSnapshotSchema.parse({
        protocol: 2,
        counters: { ...counters, smtpFailures },
        gauges: { ...gauges, smtpPending },
        eventLoopDelayMaxMs: loop?.count ? loop.max / 1e6 : null,
        timings,
      });
      loop?.reset();
      return sample;
    },
  };
}
export type Operations = ReturnType<typeof createOperations>;

// Observability never propagates a failed sink into a game or authorization decision.
export function observe(operations: Operations | undefined, action: (sink: Operations) => void) {
  try {
    if (operations) action(operations);
  } catch {
    /* No raw sink diagnostics or recursive reporting. */
  }
}

export async function observeProvider<T extends { ok: boolean; error?: ProviderFailure }>(
  operations: Operations | undefined,
  run: () => Promise<T>,
): Promise<T> {
  const started = performance.now();
  const result = await run();
  observe(operations, (sink) => {
    sink.increment("providerCalls");
    sink.increment("providerDurationMs", Math.max(0, performance.now() - started));
    const failure = result.error;
    if (!failure) return;
    switch (failure.code) {
      case "model_invalid":
        sink.increment("modelInvalid");
        break;
      case "provider_auth":
        sink.increment("providerAuth");
        break;
      case "provider_quota":
        sink.increment("providerQuota");
        break;
      case "provider_timeout":
        sink.increment("providerTimeouts");
        break;
      case "provider_unavailable":
        sink.increment(
          failure.reason === "cancelled"
            ? "providerCancelled"
            : failure.reason === "unsupported_model"
              ? "providerUnsupported"
              : "providerUnavailable",
        );
        break;
    }
  });
  return result;
}
