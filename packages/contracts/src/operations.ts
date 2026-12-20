import { z } from "zod";

export const operationCounterNames = [
  "httpResponses",
  "httpServerFailures",
  "httpRejected",
  "httpLimited",
  "httpSlow",
  "httpDurationMs",
  "analysisReads",
  "analysisWrites",
  "analysisFailures",
  "controllerSweepFailures",
  "providerCalls",
  "providerTimeouts",
  "providerUnavailable",
  "providerUnsupported",
  "providerAuth",
  "providerQuota",
  "modelInvalid",
  "providerCancelled",
  "providerDurationMs",
  "roomAccepted",
  "roomClosed",
  "roomSynchronized",
  "roomFailures",
  "roomRejected",
  "roomTimeouts",
] as const;
export const operationGaugeNames = [
  "databaseReady",
  "uptimeSeconds",
  "processStartedSeconds",
  "rssBytes",
  "eventLoopUtilization",
  "poolWaiting",
  "poolTotal",
  "roomConnections",
] as const;
export type OperationCounter = (typeof operationCounterNames)[number];
export type OperationGauge = (typeof operationGaugeNames)[number];
const measurement = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const operationsSnapshotSchema = z.strictObject({
  protocol: z.literal(1),
  counters: z.record(z.enum(operationCounterNames), measurement),
  gauges: z.record(z.enum(operationGaugeNames), measurement),
});
export type OperationsSnapshot = z.infer<typeof operationsSnapshotSchema>;

export const timedOperationsMediaType = "application/vnd.neurochess.operations.v2+json";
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
const count = z.int().nonnegative();
export const timedOperationsSnapshotSchema = z.strictObject({
  protocol: z.literal(2),
  counters: z.record(z.enum([...operationCounterNames, "smtpFailures"]), measurement),
  gauges: z.record(z.enum([...operationGaugeNames, "smtpPending"]), measurement),
  eventLoopDelayMaxMs: measurement.nullable(),
  timings: z.record(
    z.enum(operationTimingNames),
    z.strictObject({
      totalMs: measurement,
      buckets: z.array(count).length(timingBoundsMs.length + 1),
    }),
  ),
});
export type TimedOperationsSnapshot = z.infer<typeof timedOperationsSnapshotSchema>;
