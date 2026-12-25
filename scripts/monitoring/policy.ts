const counters = [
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
  "smtpFailures",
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
const gauges = [
  "databaseReady",
  "uptimeSeconds",
  "processStartedSeconds",
  "rssBytes",
  "eventLoopUtilization",
  "poolWaiting",
  "poolTotal",
  "roomConnections",
  "smtpPending",
] as const;
const timingLabels = {
  gameRestore: "Chess replay",
  aiTurn: "Reserved AI turn",
  providerRequest: "Provider HTTP request",
  databaseLock: "Database lock acquisition",
  roomReconciliation: "Periodic room reconciliation",
};
type Stage = keyof typeof timingLabels;
const stages = Object.keys(timingLabels) as Stage[];
type Timings = Record<Stage, { totalMs: number; buckets: number[] }>;

export interface Snapshot {
  protocol: 2;
  counters: Record<(typeof counters)[number], number>;
  gauges: Record<(typeof gauges)[number], number>;
  eventLoopDelayMaxMs: number | null;
  timings: Timings;
}
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function finite(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  );
}
function count(value: unknown): value is number {
  return finite(value) && Number.isSafeInteger(value);
}

// The standalone collector has no workspace dependencies. Protocol 2 fixes the
// first upper bound at 0.25 ms, doubling 20 times, then one overflow bin.
const boundsMs = Array.from({ length: 21 }, (_, index) => 2 ** (index - 2));
function parseTimings(value: unknown): Timings | null {
  const input = record(value);
  const timings = {} as Timings;
  for (const name of stages) {
    const { totalMs, buckets } = record(input[name]);
    if (!finite(totalMs) || !Array.isArray(buckets) || buckets.length !== boundsMs.length + 1) {
      return null;
    }
    const bins = Array.from<unknown>(buckets);
    if (!bins.every(count) || !count(bins.reduce((sum, n) => sum + n))) return null;
    timings[name] = { totalMs, buckets: bins };
  }
  return timings;
}

export function parseSnapshot(value: unknown): Snapshot | null {
  const root = record(value);
  if (root.protocol !== 2) return null;
  const c = record(root.counters),
    g = record(root.gauges);
  for (const key of counters) {
    const validate = key === "httpDurationMs" || key === "providerDurationMs" ? finite : count;
    if (!validate(c[key])) return null;
  }
  for (const key of gauges) {
    const validate =
      key === "uptimeSeconds" || key === "processStartedSeconds" || key === "eventLoopUtilization"
        ? finite
        : count;
    if (!validate(g[key])) return null;
  }
  if (Number(g.databaseReady) > 1 || Number(g.eventLoopUtilization) > 1) return null;
  const timings = parseTimings(root.timings);
  const delay = root.eventLoopDelayMaxMs;
  if (!timings || (delay !== null && !finite(delay))) return null;
  // Reconstruct only fixed numeric fields, discarding all other input before retention/export.
  return {
    protocol: root.protocol,
    counters: Object.fromEntries(counters.map((key) => [key, c[key]])) as Snapshot["counters"],
    gauges: Object.fromEntries(gauges.map((key) => [key, g[key]])) as Snapshot["gauges"],
    eventLoopDelayMaxMs: delay,
    timings,
  };
}

function timingFields<T>(values: (name: Stage) => [T, T, T]) {
  const fields = {} as Record<`${Stage}${"Count" | "MeanMs" | "P95Ms"}`, T>;
  for (const name of stages) {
    const [count, mean, p95] = values(name);
    fields[`${name}Count`] = count;
    fields[`${name}MeanMs`] = mean;
    fields[`${name}P95Ms`] = p95;
  }
  return fields;
}

function timingSignals(
  current: Timings | undefined,
  previous: Timings | undefined,
  restarted: boolean,
) {
  return timingFields<number | undefined>((name) => {
    if (!current || !previous) return [undefined, undefined, undefined];
    const totalMs = current[name].totalMs - (restarted ? 0 : previous[name].totalMs);
    const bins = current[name].buckets.map(
      (n, i) => n - (restarted ? 0 : (previous[name].buckets[i] ?? 0)),
    );
    if (totalMs < 0 || bins.some((n) => n < 0)) return [undefined, undefined, undefined];
    const samples = bins.reduce((sum, n) => sum + n);
    if (!samples) return [0, undefined, undefined];
    let remaining = Math.ceil(samples * 0.95);
    const index = bins.findIndex((n) => (remaining -= n) <= 0);
    // The overflow bin has no finite upper bound.
    return [samples, totalMs / samples, boundsMs[index]];
  });
}
interface Context {
  now: number;
  intervalSeconds?: number;
  edgeAvailable?: boolean;
  diskUsedPercent?: number;
  backup?: unknown;
  backupMaxAgeSeconds?: number;
}

function utcTimestamp(value: unknown): number {
  if (typeof value !== "string") return NaN;
  const iso = value.length === 20 && value.endsWith("Z") ? value.slice(0, -1) + ".000Z" : value;
  if (iso.length !== 24) return NaN;
  const ms = Date.parse(iso);
  // Date.parse normalizes impossible calendar dates, including February 29 in a common year.
  return Number.isFinite(ms) && new Date(ms).toISOString() === iso ? ms : NaN;
}

export function createBackupMonitor() {
  let latest: { started: number; completed: number; failed: boolean } | undefined;
  return ({ backup, now, backupMaxAgeSeconds }: Context) => {
    const evidence = record(backup);
    const started = utcTimestamp(evidence.startedAt);
    const completed = utcTimestamp(evidence.completedAt);
    const failed = evidence.status === "failure";
    // The same file is read every minute. Only a newer job can supersede it.
    const current =
      !latest ||
      (started === latest.started && completed === latest.completed && failed === latest.failed) ||
      (started > latest.started && completed > latest.completed);
    if (
      (!failed && evidence.status !== "success") ||
      !(started <= completed && completed <= now) ||
      !current
    ) {
      return { backupFailure: undefined, backupStale: undefined, backupUnknown: 1 };
    }
    latest = { started, completed, failed };
    const cadence = finite(backupMaxAgeSeconds) && backupMaxAgeSeconds > 0;
    return {
      backupFailure: failed || cadence ? Number(failed) : undefined,
      backupStale:
        !failed && cadence ? Number(now - started > backupMaxAgeSeconds * 1000) : undefined,
      backupUnknown: Number(!failed && !cadence),
    };
  };
}

function mean(total: number | undefined, samples: number | undefined) {
  return samples && total !== undefined ? total / samples : undefined;
}

export function deriveSignals(
  current: unknown,
  previous: unknown,
  context: Context,
  observeBackup = createBackupMonitor(),
) {
  const sample = parseSnapshot(current),
    before = parseSnapshot(previous);
  const restarted = Boolean(
    sample &&
    before &&
    (sample.gauges.processStartedSeconds !== before.gauges.processStartedSeconds ||
      sample.gauges.uptimeSeconds < before.gauges.uptimeSeconds),
  );
  const interval = context.intervalSeconds ?? 60;
  const counterWindowAvailable = Boolean(
    sample &&
    before &&
    interval > 0 &&
    interval <= 90 &&
    (restarted || counters.every((key) => sample.counters[key] >= before.counters[key])),
  );
  const delta = (...keys: (typeof counters)[number][]) =>
    sample && before && counterWindowAvailable
      ? keys.reduce(
          (sum, key) => sum + (sample.counters[key] - (restarted ? 0 : before.counters[key])),
          0,
        )
      : undefined;
  const requests = delta("httpResponses");
  return {
    apiAvailable: Number(Boolean(sample)),
    counterWindowAvailable: Number(counterWindowAvailable),
    databaseReady: sample?.gauges.databaseReady,
    edgeAvailable: Number(context.edgeAvailable === true),
    serverFailures: delta("httpServerFailures"),
    slowRequests: delta("httpSlow"),
    requests,
    limitedRequests: delta("httpLimited"),
    meanHttpLatencyMs: mean(delta("httpDurationMs"), requests),
    analysisFailures: delta("analysisFailures"),
    controllerSweepFailures: delta("controllerSweepFailures"),
    smtpFailures: delta("smtpFailures"),
    smtpPending: sample?.gauges.smtpPending,
    eventLoopDelayMaxMs: sample?.eventLoopDelayMaxMs ?? undefined,
    ...timingSignals(
      sample?.timings,
      counterWindowAvailable ? before?.timings : undefined,
      restarted,
    ),
    providerFailures: delta("providerTimeouts", "providerUnavailable"),
    providerTimeouts: delta("providerTimeouts"),
    providerAuth: delta("providerAuth"),
    providerUnsupported: delta("providerUnsupported"),
    providerQuota: delta("providerQuota"),
    modelInvalid: delta("modelInvalid"),
    providerCancelled: delta("providerCancelled"),
    meanProviderLatencyMs: mean(delta("providerDurationMs"), delta("providerCalls")),
    roomFailures: delta("roomFailures", "roomTimeouts"),
    roomDisconnects: delta("roomClosed"),
    roomConnections: sample?.gauges.roomConnections,
    rssBytes: sample?.gauges.rssBytes,
    eventLoopUtilization: sample?.gauges.eventLoopUtilization,
    poolWaiting: sample?.gauges.poolWaiting,
    diskUsedPercent:
      finite(context.diskUsedPercent) && context.diskUsedPercent <= 100
        ? context.diskUsedPercent
        : 100,
    ...observeBackup(context),
    restarted: counterWindowAvailable ? Number(restarted) : undefined,
  };
}
export type Signals = ReturnType<typeof deriveSignals>;

function atLeast(value: number | undefined, threshold: number) {
  return value !== undefined && value >= threshold;
}

export const alertRules = [
  {
    id: "ApiUnavailable",
    seconds: 120,
    severity: "CRITICAL",
    test: (s: Signals) => !s.apiAvailable || !s.edgeAvailable,
    action:
      "Check Caddy/public HTTPS, container exit status, /health and rollout state. Keep one API owner; follow restart recovery.",
  },
  {
    id: "DatabaseUnavailable",
    seconds: 120,
    severity: "CRITICAL",
    test: (s: Signals) => Boolean(s.apiAvailable && !s.databaseReady),
    action:
      "Check PostgreSQL health, TLS certificate expiry, disk and pool waits. Do not replace volumes or secrets.",
  },
  {
    id: "ServerFailures",
    seconds: 120,
    severity: "CRITICAL",
    test: (s: Signals) => atLeast(s.serverFailures, 5),
    action:
      "Check database readiness and fixed error codes, then compare the release. Follow schema-compatible rollback if needed.",
  },
  {
    id: "ResourcePressure",
    seconds: 300,
    severity: "WARNING",
    test: (s: Signals) =>
      atLeast(s.rssBytes, 900 * 1024 * 1024) ||
      atLeast(s.eventLoopUtilization, 0.9) ||
      atLeast(s.poolWaiting, 1) ||
      s.diskUsedPercent >= 85 ||
      atLeast(s.roomConnections, 900),
    action:
      "Check memory, event-loop load, database waits and disk. Stop nonessential work; do not add a second API owner.",
  },
  {
    id: "ProviderFailures",
    seconds: 120,
    severity: "WARNING",
    test: (s: Signals) => atLeast(s.providerFailures, 3),
    action:
      "Check provider status and outbound connectivity. Games stay paused for explicit user retry; never replay inference automatically.",
  },
  {
    id: "RoomRecoveryFailures",
    seconds: 120,
    severity: "WARNING",
    test: (s: Signals) => atLeast(s.roomFailures, 5) || atLeast(s.roomDisconnects, 30),
    action:
      "Check API/database availability, proxy upgrades and connection pressure. Clients resynchronize; do not change game results.",
  },
  {
    id: "AnalysisFailures",
    seconds: 120,
    severity: "WARNING",
    test: (s: Signals) => atLeast(s.analysisFailures, 5),
    action:
      "Check database health and analysis API failures. Chess remains independent; clients retain explicit persistence retry.",
  },
  {
    id: "SlowRequests",
    seconds: 300,
    severity: "WARNING",
    test: (s: Signals) => atLeast(s.slowRequests, 10),
    action:
      "Check database waits, event-loop load and resource pressure. Provider turn/discovery latency is displayed separately.",
  },
  {
    id: "BackupFailure",
    seconds: 0,
    severity: "CRITICAL",
    test: (s: Signals) => Boolean(s.backupFailure),
    action:
      "Inspect the backup job exit status and destination capacity/access. Preserve the last good copy; follow the approved recovery runbook.",
  },
  {
    id: "BackupStale",
    seconds: 0,
    severity: "CRITICAL",
    test: (s: Signals) => Boolean(s.backupStale),
    action:
      "Verify the timer and latest confirmed recovery point. Check for a stalled job before starting another backup.",
  },
  {
    id: "BackupUnknown",
    seconds: 0,
    severity: "WARNING",
    test: (s: Signals) => Boolean(s.backupUnknown),
    action:
      "Check the backup job, its start and completion timestamps and the configured maximum age.",
  },
] as const;
export type AlertId = (typeof alertRules)[number]["id"];
export type ActiveAlerts = Record<AlertId, boolean>;
function observationAvailable(alert: AlertId, signals: Signals) {
  if (alert === "BackupFailure") return signals.backupFailure !== undefined;
  if (alert === "BackupStale") return signals.backupStale !== undefined;
  if (alert === "DatabaseUnavailable") return Boolean(signals.apiAvailable);
  if (alert === "ResourcePressure") {
    return Boolean(signals.apiAvailable || signals.diskUsedPercent >= 85);
  }
  if (
    [
      "ServerFailures",
      "ProviderFailures",
      "RoomRecoveryFailures",
      "AnalysisFailures",
      "SlowRequests",
    ].includes(alert)
  ) {
    return Boolean(signals.counterWindowAvailable);
  }
  return true;
}
export function createAlertEvaluator() {
  const since = new Map<AlertId, number>();
  const active = Object.fromEntries(alertRules.map(({ id }) => [id, false])) as ActiveAlerts;
  let previousTime: number | undefined;
  return (signals: Signals, now: number) => {
    // A missed collection interval cannot establish continuous failure.
    if (previousTime !== undefined && (now - previousTime > 90_000 || now < previousTime)) {
      since.clear();
    }
    previousTime = now;
    const transitions: { alert: AlertId; state: "firing" | "resolved" }[] = [];
    for (const rule of alertRules) {
      if (!observationAvailable(rule.id, signals)) {
        since.delete(rule.id);
        continue;
      }
      if (rule.test(signals)) since.set(rule.id, since.get(rule.id) ?? now);
      else since.delete(rule.id);
      const start = since.get(rule.id);
      const next = start !== undefined && (active[rule.id] || now - start >= rule.seconds * 1000);
      if (next !== active[rule.id]) {
        transitions.push({ alert: rule.id, state: next ? "firing" : "resolved" });
      }
      active[rule.id] = next;
    }
    return { active: { ...active }, transitions };
  };
}

const labels: Record<keyof Signals, string> = {
  counterWindowAvailable: "Counter interval available",
  edgeAvailable: "Public web/API HTTPS reachable",
  apiAvailable: "API available",
  databaseReady: "Database ready",
  serverFailures: "Server failures",
  slowRequests: "Slow requests",
  requests: "HTTP responses",
  limitedRequests: "Rate limited requests",
  meanHttpLatencyMs: "Mean HTTP latency (ms)",
  analysisFailures: "Analysis persistence failures",
  controllerSweepFailures: "Failed AI controller sweeps",
  smtpFailures: "Failed SMTP deliveries",
  smtpPending: "Pending SMTP deliveries",
  eventLoopDelayMaxMs: "Maximum event-loop delay (ms)",
  ...timingFields<string>((name) => [
    `${timingLabels[name]} count`,
    `${timingLabels[name]} mean (ms)`,
    `${timingLabels[name]} p95 upper bound (ms)`,
  ]),
  providerFailures: "Provider infrastructure failures",
  providerTimeouts: "Provider timeouts",
  providerAuth: "Provider authentication failures",
  providerUnsupported: "Unsupported model selections",
  providerQuota: "Provider quota failures",
  modelInvalid: "Invalid model outputs",
  providerCancelled: "Cancelled provider work",
  meanProviderLatencyMs: "Mean provider latency (ms)",
  roomFailures: "Room recovery failures",
  roomDisconnects: "Room disconnects",
  roomConnections: "Room connections",
  rssBytes: "API RSS (bytes)",
  eventLoopUtilization: "Event-loop utilization",
  poolWaiting: "Database pool waiters",
  diskUsedPercent: "Host disk used (%)",
  backupFailure: "Backup job failed",
  backupStale: "Verified backup exceeds age limit",
  backupUnknown: "Backup evidence unknown",
  restarted: "API restarted",
};
export function renderDashboard(
  signals: Signals,
  active: ActiveAlerts,
  now: number,
  exportAvailable = true,
) {
  const rows = (Object.keys(labels) as (keyof Signals)[])
    .map((key) => {
      const value = signals[key];
      return `<tr><th>${labels[key]}</th><td>${value?.toFixed(2) ?? "unavailable"}</td></tr>`;
    })
    .join("");
  const states = alertRules
    .map(
      (rule) =>
        `<li>${rule.id}: ${active[rule.id] ? "FIRING — " + rule.action : observationAvailable(rule.id, signals) ? "clear" : "unavailable"}</li>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Private arena operations</title><style>body{font:18px system-ui;max-width:900px;margin:2rem auto;padding:1rem;background:#111827;color:#f9fafb}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:.4rem;border-bottom:1px solid #64748b}li{margin:.5rem 0}</style><h1>Private arena operations</h1><p>Snapshot: ${new Date(now).toISOString()}. Stale after 90 seconds. Counters describe the last collection interval; first collection establishes a baseline.</p><p>Cloud export: ${exportAvailable ? "available" : "unavailable — inspect collector/IAM/OCI ingestion"}.</p><h2>Alerts</h2><ul>${states}</ul><h2>Current signals</h2><table><tbody>${rows}</tbody></table></html>`;
}
// Keep the atomic OCI request within 50 streams, including heartbeat and alarms.
const localOnly = new Set(stages.flatMap((name) => [`${name}Count`, `${name}MeanMs`]));
export function ociMetrics(
  compartmentId: string,
  signals: Signals,
  active: ActiveAlerts,
  now: number,
) {
  const values = {
    Heartbeat: 1,
    ...Object.fromEntries(
      (Object.keys(labels) as (keyof Signals)[])
        .filter((name) => !localOnly.has(name) && signals[name] !== undefined)
        .map((name) => [name, signals[name]]),
    ),
    ...Object.fromEntries(
      alertRules
        .filter(({ id }) => observationAvailable(id, signals) || active[id])
        .map(({ id }) => [id, Number(active[id])]),
    ),
  };
  return Object.entries(values).map(([name, value]) => ({
    namespace: "neurochess_ops",
    compartmentId,
    name,
    dimensions: { service: "arena" },
    datapoints: [{ timestamp: new Date(now).toISOString(), value, count: 1 }],
  }));
}
export function ociAlarms(compartmentId: string, topic: string) {
  return [
    ...alertRules.map((rule) => ({
      displayName: rule.id,
      query: `${rule.id}[1m]{service = "arena"}.max() > 0`,
      severity: rule.severity,
      pendingDuration: "PT1M",
      body: `Responder: deployment owner. ${rule.action} See docs/operations.md#operational-monitoring.`,
    })),
    {
      displayName: "MonitoringAbsent",
      query: 'Heartbeat[1m]{service = "arena"}.groupBy(service).absent(72h)',
      severity: "CRITICAL",
      pendingDuration: "PT5M",
      body: "Responder: deployment owner. Check VM reachability, collector service, OCI agent/IAM, ingestion and topic delivery. Missing telemetry is not healthy; an OCI RESET after 72h is not recovery. See docs/operations.md#operational-monitoring.",
    },
  ].map((alarm) => ({
    ...alarm,
    compartmentId,
    metricCompartmentId: compartmentId,
    namespace: "neurochess_ops",
    destinations: [topic],
    resolution: "1m",
    isEnabled: true,
    repeatNotificationDuration: "PT1H",
    messageFormat: "ONS_OPTIMIZED",
  }));
}
