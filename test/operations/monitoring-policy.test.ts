import {
  operationCounterNames,
  operationGaugeNames,
  operationsSnapshotSchema,
  operationTimingNames,
  timingBoundsMs,
} from "@neurochess/contracts";
import { describe, expect, it } from "vitest";

import { createOperations } from "../../apps/api/src/monitoring/operations.js";
import {
  createAlertEvaluator,
  deriveSignals,
  ociAlarms,
  ociMetrics,
  parseSnapshot,
  renderDashboard,
} from "../../scripts/monitoring/policy.ts";

const healthy = () => ({
  ...createOperations().snapshot(),
  gauges: {
    ...createOperations().snapshot().gauges,
    databaseReady: 1,
    uptimeSeconds: 120,
    rssBytes: 100_000_000,
    eventLoopUtilization: 0.1,
  },
});
const backup = {
  status: "success",
  startedAt: "2026-10-15T00:00:00.000Z",
  completedAt: "2026-10-15T00:00:00.000Z",
};
const at = Date.parse(backup.completedAt);
const signals = () =>
  deriveSignals(healthy(), healthy(), {
    edgeAvailable: true,
    diskUsedPercent: 30,
    backup,
    backupMaxAgeSeconds: 3600,
    now: at,
  });

describe("private operational alert policy", () => {
  it("accepts only complete protocol 1 snapshots at both boundaries", () => {
    const sample = healthy();
    expect(sample.protocol).toBe(1);
    expect(parseSnapshot(sample)).toEqual(sample);
    for (const invalid of [
      { ...sample, protocol: sample.protocol + 1 },
      { ...sample, protocol: undefined },
      { protocol: 1, counters: sample.counters, gauges: sample.gauges },
    ]) {
      expect(operationsSnapshotSchema.safeParse(invalid).success).toBe(false);
      expect(parseSnapshot(invalid)).toBeNull();
    }
  });

  it("requires every measurement before projecting the private snapshot", () => {
    const sample = healthy();
    for (const [group, names] of [
      ["counters", operationCounterNames],
      ["gauges", operationGaugeNames],
      ["timings", operationTimingNames],
    ] as const) {
      for (const name of names) {
        const incomplete = structuredClone(sample);
        Reflect.deleteProperty(incomplete[group], name);
        expect(operationsSnapshotSchema.safeParse(incomplete).success, name).toBe(false);
        expect(parseSnapshot(incomplete), name).toBeNull();
      }
    }
    const healthySnapshot = structuredClone(sample);
    Object.assign(sample.counters, { extra: "private-canary" });
    Object.assign(sample.gauges, { extra: "private-canary" });
    expect(parseSnapshot(sample)).toEqual(healthySnapshot);
  });

  it.each([
    ["counters", "httpServerFailures", 0.5],
    ["counters", "smtpFailures", 1.5],
    ["gauges", "poolTotal", -1],
    ["gauges", "databaseReady", 0.5],
    ["gauges", "eventLoopUtilization", 1.1],
    ["gauges", "roomConnections", 0.1],
  ] as const)("rejects invalid %s.%s at both boundaries", (group, key, value) => {
    const sample = healthy();
    Reflect.set(sample[group], key, value);
    expect(operationsSnapshotSchema.safeParse(sample).success).toBe(false);
    expect(parseSnapshot(sample)).toBeNull();
  });

  it("distinguishes an idle interval from completed requests with measured zero latency", () => {
    const before = healthy();
    const idle = deriveSignals(before, before, { now: at });
    const { active } = createAlertEvaluator()(idle, at);
    const metrics = ociMetrics("fixture", idle, active, at).map(({ name }) => name);
    expect(metrics).toContain("requests");
    expect(metrics).not.toContain("meanHttpLatencyMs");
    expect(metrics).not.toContain("meanProviderLatencyMs");
    expect(renderDashboard(idle, active, at)).toContain(
      "Mean HTTP latency (ms)</th><td>unavailable",
    );
    const current = structuredClone(before);
    current.counters.httpResponses = 1;
    current.counters.providerCalls = 2;
    current.counters.providerDurationMs = 1.5;
    expect(operationsSnapshotSchema.safeParse(current).success).toBe(true);
    expect(deriveSignals(current, before, { now: at })).toMatchObject({
      meanHttpLatencyMs: 0,
      meanProviderLatencyMs: 0.75,
    });
  });

  it("holds an active incident across a counter regression until a valid interval", () => {
    const evaluate = createAlertEvaluator();
    const sample = healthy();
    const context = {
      now: at,
      backup,
      backupMaxAgeSeconds: 3600,
      edgeAvailable: true,
      diskUsedPercent: 10,
    };
    for (const minute of [0, 1, 2, 3, 4]) {
      const before = structuredClone(sample);
      sample.gauges.uptimeSeconds += 60;
      sample.counters.httpResponses += 10;
      sample.counters.httpServerFailures = [5, 10, 15, 1, 1][minute]!;
      const now = at + minute * 60_000;
      const result = deriveSignals(sample, before, { ...context, now });
      const { active } = evaluate(result, now);
      if (minute === 3) {
        expect(result.counterWindowAvailable).toBe(0);
        expect(result.serverFailures).toBeUndefined();
        expect(result.controllerSweepFailures).toBeUndefined();
        expect(result.smtpFailures).toBeUndefined();
      }
      expect(active.ServerFailures).toBe(minute === 2 || minute === 3);
    }
  });

  it("compares only completed interval samples and exports a fixed set of timing fields", () => {
    const ops = createOperations();
    ops.duration("gameRestore", 500);
    ops.smtp(1, true);
    const before = ops.snapshot();
    for (const name of operationTimingNames) {
      for (let i = 0; i < 19; i++) ops.duration(name, 1.5);
      ops.duration(name, 100);
    }
    ops.smtp(3, true);
    const current = ops.snapshot();
    current.eventLoopDelayMaxMs = 30;
    const result = deriveSignals(current, before, { now: at, backup, backupMaxAgeSeconds: 3600 });
    expect(result).toMatchObject({ smtpPending: 3, smtpFailures: 1, eventLoopDelayMaxMs: 30 });
    const { active } = createAlertEvaluator()(result, at);
    const metrics = ociMetrics("fixture", result, active, at);
    expect(metrics.length).toBeLessThanOrEqual(50);
    expect(metrics.map((entry) => entry.name)).toEqual(
      expect.arrayContaining([
        "Heartbeat",
        "smtpFailures",
        "smtpPending",
        "eventLoopDelayMaxMs",
        "controllerSweepFailures",
      ]),
    );
    for (const name of operationTimingNames) {
      expect(result[`${name}Count`]).toBe(20);
      expect(result[`${name}MeanMs`]).toBe(6.425);
      expect(result[`${name}P95Ms`]).toBe(2);
      expect(metrics.find((entry) => entry.name === `${name}P95Ms`)?.datapoints[0]?.value).toBe(2);
    }
    expect(renderDashboard(result, active, at)).toContain("p95");
    expect(metrics.every((metric) => Object.keys(metric.dimensions).length === 1)).toBe(true);
    expect(JSON.stringify(current).length).toBeLessThan(32768);
    expect(deriveSignals(current, current, { now: at }).gameRestoreMeanMs).toBeUndefined();
    expect(deriveSignals(current, current, { now: at }).gameRestoreCount).toBe(0);
  });

  it("omits missing windows, handles restarts and validates fixed bucket bounds", () => {
    const ops = createOperations();
    const before = ops.snapshot();
    for (const ms of timingBoundsMs) ops.duration("gameRestore", ms);
    const current = ops.snapshot();
    expect(current.timings.gameRestore.buckets).toEqual([...timingBoundsMs.map(() => 1), 0]);
    for (const previous of [null, { ...before, protocol: before.protocol + 1 }]) {
      const baseline = deriveSignals(current, previous, { now: at });
      expect(baseline.apiAvailable).toBe(1);
      expect(baseline.gameRestoreCount).toBeUndefined();
      expect(baseline.smtpFailures).toBeUndefined();
    }
    expect(
      deriveSignals(current, before, { now: at, intervalSeconds: 91 }).gameRestoreCount,
    ).toBeUndefined();
    const restart = createOperations();
    restart.duration("gameRestore", 3.5);
    const next = restart.snapshot();
    next.gauges.processStartedSeconds = current.gauges.processStartedSeconds + 1;
    expect(deriveSignals(next, current, { now: at })).toMatchObject({
      restarted: 1,
      gameRestoreCount: 1,
      gameRestoreMeanMs: 3.5,
      gameRestoreP95Ms: 4,
    });
    Object.assign(next.timings, { "private-canary": current.timings.aiTurn });
    Object.assign(next.timings.aiTurn, { token: "private-canary" });
    expect(JSON.stringify(parseSnapshot(next))).not.toContain("canary");
    next.timings.gameRestore.buckets.push(1);
    expect(parseSnapshot(next)).toBeNull();
    current.timings.gameRestore.buckets[0] = -1;
    expect(parseSnapshot(current)).toBeNull();
  });

  it("reports failed controller sweeps only over intervals with a baseline", () => {
    const before = healthy();
    const current = structuredClone(before);
    before.counters.controllerSweepFailures = 3;
    current.counters.controllerSweepFailures = 5;
    const collect = (previous: unknown) => {
      const result = deriveSignals(current, previous, { now: at });
      const { active } = createAlertEvaluator()(result, at);
      return ociMetrics("fixture", result, active, at).find(
        (metric) => metric.name === "controllerSweepFailures",
      );
    };
    expect(collect(before)?.datapoints).toMatchObject([{ value: 2 }]);
    expect(collect(null)).toBeUndefined();
    const incomplete = structuredClone(before);
    Reflect.deleteProperty(incomplete.counters, "controllerSweepFailures");
    for (const invalid of [
      incomplete,
      { ...before, protocol: before.protocol + 1 },
      { ...before, timings: undefined },
    ]) {
      expect(deriveSignals(invalid, before, { now: at }).apiAvailable).toBe(0);
      expect(collect(invalid)).toBeUndefined();
    }
  });

  it.each([
    { alert: "ApiUnavailable", changed: { edgeAvailable: 0 }, seconds: 120 },
    { alert: "DatabaseUnavailable", changed: { databaseReady: 0 }, seconds: 120 },
    { alert: "ServerFailures", changed: { serverFailures: 5 }, seconds: 120 },
    { alert: "ResourcePressure", changed: { poolWaiting: 1 }, seconds: 300 },
    { alert: "ResourcePressure", changed: { rssBytes: 1_000_000_000 }, seconds: 300 },
    { alert: "ResourcePressure", changed: { diskUsedPercent: 85 }, seconds: 300 },
    { alert: "ResourcePressure", changed: { eventLoopUtilization: 0.95 }, seconds: 300 },
    { alert: "ProviderFailures", changed: { providerFailures: 3 }, seconds: 120 },
    { alert: "RoomRecoveryFailures", changed: { roomFailures: 5 }, seconds: 120 },
    { alert: "RoomRecoveryFailures", changed: { roomDisconnects: 30 }, seconds: 120 },
    { alert: "AnalysisFailures", changed: { analysisFailures: 5 }, seconds: 120 },
    { alert: "SlowRequests", changed: { slowRequests: 10 }, seconds: 300 },
    { alert: "BackupFailure", changed: { backupFailure: 1 }, seconds: 0 },
    { alert: "BackupStale", changed: { backupStale: 1 }, seconds: 0 },
    { alert: "BackupUnknown", changed: { backupUnknown: 1 }, seconds: 0 },
  ])("generates and resolves $alert from a controlled fault", ({ alert, changed, seconds }) => {
    const evaluate = createAlertEvaluator();
    const observed = [];
    for (let elapsed = 0; elapsed <= seconds; elapsed += 60) {
      observed.push(...evaluate({ ...signals(), ...changed }, at + elapsed * 1000).transitions);
    }
    expect(observed).toEqual([{ alert, state: "firing" }]);
    expect(evaluate(signals(), at + (seconds + 60) * 1000).transitions).toEqual([
      { alert, state: "resolved" },
    ]);
  });
  it("fires sustained outages once, resolves on recovery and separates provider/model failures", () => {
    const evaluate = createAlertEvaluator();
    const bad = { ...signals(), apiAvailable: 0 };
    expect(evaluate(bad, at).transitions).toEqual([]);
    expect(evaluate(bad, at + 60_000).transitions).toEqual([]);
    expect(evaluate(bad, at + 120_000).transitions).toEqual([
      { alert: "ApiUnavailable", state: "firing" },
    ]);
    expect(evaluate(bad, at + 180_000).transitions).toEqual([]);
    expect(evaluate(signals(), at + 240_000).transitions).toEqual([
      { alert: "ApiUnavailable", state: "resolved" },
    ]);
    const sample = healthy();
    sample.counters.modelInvalid = 100;
    sample.counters.providerAuth = 100;
    sample.counters.providerQuota = 100;
    sample.counters.providerCancelled = 100;
    expect(
      deriveSignals(sample, healthy(), {
        diskUsedPercent: 30,
        backup,
        backupMaxAgeSeconds: 3600,
        now: at,
      }).providerFailures,
    ).toBe(0);
    sample.counters.providerTimeouts = 3;
    expect(
      deriveSignals(sample, healthy(), {
        diskUsedPercent: 30,
        backup,
        backupMaxAgeSeconds: 3600,
        now: at,
      }).providerFailures,
    ).toBe(3);
  });

  it("treats missing, invalid, future and stale backup evidence as unhealthy without inventing a schedule", () => {
    for (const value of [
      undefined,
      { status: "success", completedAt: backup.completedAt },
      { ...backup, startedAt: "private-canary" },
      { ...backup, startedAt: new Date(at + 1000).toISOString() },
      { ...backup, completedAt: "private-canary" },
      { ...backup, completedAt: new Date(at + 1000).toISOString() },
    ]) {
      expect(
        deriveSignals(healthy(), null, {
          diskUsedPercent: 0,
          backup: value,
          backupMaxAgeSeconds: 3600,
          now: at,
        }).backupUnknown,
      ).toBe(1);
    }
    expect(
      deriveSignals(healthy(), null, { diskUsedPercent: 0, backup, now: at }).backupUnknown,
    ).toBe(1);
    expect(
      deriveSignals(healthy(), null, {
        diskUsedPercent: 0,
        backup,
        backupMaxAgeSeconds: 3600,
        now: at + 3_601_000,
      }).backupStale,
    ).toBe(1);
    expect(
      deriveSignals(healthy(), null, {
        diskUsedPercent: 0,
        backup: { ...backup, status: "failure" },
        now: at,
      }).backupFailure,
    ).toBe(1);
  });
  it.each([
    "2026-02-29T23:54:00.000Z",
    "2026-03-01",
    "2026-03-01T08:00:00",
    "03/01/2026",
    "2026-02-28T24:00:00Z",
    "2026-03-01T19:00:00+01:00",
  ])("holds both incidents when a success contains a noncanonical date %s", (invalid) => {
    const now = Date.parse("2026-03-02T00:00:00.000Z");
    const evaluate = createAlertEvaluator();
    const observe = (status: string, startedAt: string, completedAt: string) => {
      const current = deriveSignals(null, null, {
        now,
        backup: { status, startedAt, completedAt },
        backupMaxAgeSeconds: 86400,
      });
      return evaluate(current, now).active;
    };
    const end = "2026-03-01T23:59:00.000Z";
    observe("success", "2026-02-28T23:59:59.999Z", "2026-03-01T00:00:01Z");
    observe("failure", "2026-03-01T01:00:00Z", "2026-03-01T01:00:05Z");
    const expected = { BackupFailure: true, BackupStale: true, BackupUnknown: true };
    expect(observe("success", invalid, end)).toMatchObject(expected);
    expect(observe("success", "2026-03-01T00:00:00Z", invalid)).toMatchObject(expected);
    expect(observe("success", "2026-03-01T00:00:00Z", end)).toMatchObject({
      BackupFailure: false,
      BackupStale: false,
      BackupUnknown: false,
    });
  });
  it("measures staleness from snapshot start separately from a failed job", () => {
    const evaluate = createAlertEvaluator();
    const observe = (ageSeconds: number, status: unknown) => {
      const now = at + ageSeconds * 1000;
      const result = deriveSignals(healthy(), healthy(), {
        now,
        backup: status && {
          status,
          startedAt: backup.completedAt,
          completedAt: new Date(at + 240_000).toISOString(),
        },
        backupMaxAgeSeconds: 86400,
        diskUsedPercent: 30,
        edgeAvailable: true,
      });
      return evaluate(result, now).active;
    };
    expect(observe(43_440, "success")).toMatchObject({ BackupStale: false, BackupFailure: false });
    expect(observe(86_400, "success").BackupStale).toBe(false);
    expect(observe(86_401, "success")).toMatchObject({ BackupStale: true, BackupFailure: false });
    const incomplete = deriveSignals(healthy(), healthy(), {
      now: at + 86_461_000,
      backup: { status: "success", completedAt: new Date(at + 240_000).toISOString() },
      backupMaxAgeSeconds: 86400,
    });
    expect(evaluate(incomplete, at + 86_461_000).active).toMatchObject({
      BackupStale: true,
      BackupUnknown: true,
    });
    expect(observe(86_521, ["success"])).toMatchObject({ BackupStale: true, BackupUnknown: true });
    expect(observe(86_581, "failure")).toMatchObject({ BackupStale: true, BackupFailure: true });
    expect(observe(86_641, ["failure"])).toMatchObject({
      BackupStale: true,
      BackupFailure: true,
      BackupUnknown: true,
    });
  });
  it("keeps a backup failure open when its status becomes unreadable", () => {
    const evaluate = createAlertEvaluator();
    expect(evaluate({ ...signals(), backupFailure: 1 }, at).active.BackupFailure).toBe(true);
    const unknown = deriveSignals(healthy(), healthy(), {
      now: at + 60_000,
      backup: { status: "success", completedAt: backup.completedAt },
      backupMaxAgeSeconds: 86400,
    });
    const { active } = evaluate(unknown, at + 60_000);
    expect(active.BackupFailure).toBe(true);
    const metrics = ociMetrics("fixture", unknown, active, at);
    expect(metrics.find(({ name }) => name === "BackupFailure")?.datapoints).toMatchObject([
      { value: 1 },
    ]);
    expect(metrics.map(({ name }) => name)).not.toContain("backupFailure");
    expect(renderDashboard(unknown, active, at)).toContain("Backup job failed</th><td>unavailable");
    expect(evaluate(signals(), at + 120_000).active.BackupFailure).toBe(false);
  });

  it("handles restarts and telemetry failure without negative rates or private payloads", () => {
    const previous = healthy();
    previous.counters.httpServerFailures = 100;
    const restarted = healthy();
    restarted.gauges.uptimeSeconds = 1;
    restarted.counters.httpServerFailures = 2;
    const result = deriveSignals(restarted, previous, {
      diskUsedPercent: 30,
      backup,
      backupMaxAgeSeconds: 3600,
      now: at,
    });
    expect(result.serverFailures).toBe(2);
    expect(result.restarted).toBe(1);
    const later = {
      ...restarted,
      gauges: { ...restarted.gauges, uptimeSeconds: 200, processStartedSeconds: 200 },
    };
    expect(
      deriveSignals(
        later,
        { ...previous, gauges: { ...previous.gauges, processStartedSeconds: 100 } },
        { now: at },
      ).restarted,
    ).toBe(1);
    expect(
      deriveSignals({ protocol: 1, counters: { secret: "private-canary" } }, previous, { now: at })
        .apiAvailable,
    ).toBe(0);
    const evaluated = createAlertEvaluator()(result, at);
    const payload = ociMetrics("ocid1.compartment.oc1..fixture", result, evaluated.active, at);
    expect(
      payload.every((metric) => JSON.stringify(metric.dimensions) === '{"service":"arena"}'),
    ).toBe(true);
    expect(JSON.stringify(payload)).not.toContain("canary");
    expect(renderDashboard(result, evaluated.active, at)).toContain("Database ready");
    expect(renderDashboard(result, evaluated.active, at)).not.toContain("<script");
    const alarms = ociAlarms(
      "ocid1.compartment.oc1..fixture",
      "ocid1.onstopic.oc1.eu-frankfurt-1.fixture",
    );
    expect(alarms.find((alarm) => alarm.displayName === "MonitoringAbsent")?.query).toBe(
      'Heartbeat[1m]{service = "arena"}.groupBy(service).absent(72h)',
    );
    expect(alarms.every((alarm) => alarm.body.includes("Responder: deployment owner"))).toBe(true);
  });
  it("keeps a firing incident open across missing observations and fences a new pending period", () => {
    const evaluate = createAlertEvaluator();
    const failed = { ...signals(), apiAvailable: 0 };
    for (const offset of [0, 60_000, 120_000]) evaluate(failed, at + offset);
    expect(evaluate(failed, at + 360_000).active.ApiUnavailable).toBe(true);
  });
  it("does not resolve failures or publish measured zeroes through a lost scrape and recovery baseline", () => {
    const evaluate = createAlertEvaluator();
    const failed = {
      ...signals(),
      serverFailures: 5,
      providerFailures: 3,
      roomFailures: 5,
      analysisFailures: 5,
      rssBytes: 1_000_000_000,
    };
    for (let seconds = 0; seconds <= 300; seconds += 60) evaluate(failed, at + seconds * 1000);
    const missing = deriveSignals(null, healthy(), {
      now: at,
      edgeAvailable: true,
      diskUsedPercent: 10,
      backup,
      backupMaxAgeSeconds: 3600,
    });
    const state = evaluate(missing, at + 360_000);
    expect(state.transitions).toEqual([]);
    expect(state.active).toMatchObject({
      ServerFailures: true,
      ProviderFailures: true,
      RoomRecoveryFailures: true,
      AnalysisFailures: true,
      ResourcePressure: true,
    });
    expect(
      ociMetrics("ocid1.compartment.oc1..fixture", missing, state.active, at).some(
        (metric) => metric.name === "serverFailures",
      ),
    ).toBe(false);
    expect(renderDashboard(missing, state.active, at)).toContain("unavailable");
    const baseline = deriveSignals(healthy(), null, {
      now: at,
      edgeAvailable: true,
      diskUsedPercent: 10,
      backup,
      backupMaxAgeSeconds: 3600,
    });
    expect(evaluate(baseline, at + 420_000).active.ServerFailures).toBe(true);
    expect(evaluate(signals(), at + 480_000).active.ServerFailures).toBe(false);
  });
});
