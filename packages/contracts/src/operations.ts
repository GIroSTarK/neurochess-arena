import { z } from "zod";

const measurement = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER);
const count = z.int().nonnegative();
const counters = z.strictObject({
  httpResponses: count,
  httpServerFailures: count,
  httpRejected: count,
  httpLimited: count,
  httpSlow: count,
  httpDurationMs: measurement,
  analysisReads: count,
  analysisWrites: count,
  analysisFailures: count,
  controllerSweepFailures: count,
  providerCalls: count,
  providerTimeouts: count,
  providerUnavailable: count,
  providerUnsupported: count,
  providerAuth: count,
  providerQuota: count,
  modelInvalid: count,
  providerCancelled: count,
  providerDurationMs: measurement,
  roomAccepted: count,
  roomClosed: count,
  roomSynchronized: count,
  roomFailures: count,
  roomRejected: count,
  roomTimeouts: count,
  smtpFailures: count,
});
const gauges = z.strictObject({
  databaseReady: count.max(1),
  uptimeSeconds: measurement,
  processStartedSeconds: measurement,
  rssBytes: count,
  eventLoopUtilization: measurement.max(1),
  poolWaiting: count,
  poolTotal: count,
  roomConnections: count,
  smtpPending: count,
});
export const operationCounterNames = Object.freeze(counters.keyof().options);
export const operationGaugeNames = Object.freeze(gauges.keyof().options);
export type OperationCounter = (typeof operationCounterNames)[number];
export type OperationGauge = (typeof operationGaugeNames)[number];
export const operationTimingNames = [
  "gameRestore",
  "aiTurn",
  "providerRequest",
  "databaseLock",
  "roomReconciliation",
] as const;
export type OperationTiming = (typeof operationTimingNames)[number];

// Non-cumulative bins, from 0.25 ms to 262144 ms, then overflow.
export const timingBoundsMs = Object.freeze(
  Array.from({ length: 21 }, (_, index) => 2 ** (index - 2)),
);
export const operationsSnapshotSchema = z.strictObject({
  protocol: z.literal(2),
  counters,
  gauges,
  eventLoopDelayMaxMs: measurement.nullable(),
  timings: z.record(
    z.enum(operationTimingNames),
    z.strictObject({
      totalMs: measurement,
      buckets: z
        .array(count)
        .length(timingBoundsMs.length + 1)
        .refine((bins) => Number.isSafeInteger(bins.reduce((sum, n) => sum + n, 0))),
    }),
  ),
});
export type OperationsSnapshot = z.infer<typeof operationsSnapshotSchema>;
