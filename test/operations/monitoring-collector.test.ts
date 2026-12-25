import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { createOperations } from "../../apps/api/src/monitoring/operations.js";
import { createCollector } from "../../scripts/monitoring/collector.ts";

describe("isolated monitoring collector", () => {
  it("uses the observation time and rejects a replayed success without clearing the failure", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nc-monitor-backup-"));
    try {
      const start = Date.parse("2026-12-12T02:00:00.000Z");
      const iso = (ms: number) => new Date(start + ms).toISOString();
      let now = start;
      let backup: unknown = { status: "failure", startedAt: iso(-2000), completedAt: iso(10) };
      const operations = createOperations();
      operations.gauge("databaseReady", 1);
      const changes: string[] = [];
      let published: string[] = [];
      const collector = createCollector(
        { compartmentId: "fixture", directory },
        {
          now: () => now,
          async scrape() {
            now += 20;
            return operations.snapshot();
          },
          async context() {
            return { backup, backupMaxAgeSeconds: 86400, diskUsedPercent: 10, edgeAvailable: true };
          },
          async publish(metrics) {
            published = metrics.map(({ name }) => name);
          },
          event({ alert, state }) {
            if (alert === "BackupFailure") changes.push(state);
          },
        },
      );
      const read = async () => {
        await collector.tick(now);
        now += 60_000;
        return JSON.parse(await readFile(join(directory, "status.json"), "utf8")) as unknown;
      };
      expect(await read()).toMatchObject({ active: { BackupFailure: true, BackupUnknown: false } });
      expect(await read()).toMatchObject({ active: { BackupFailure: true, BackupUnknown: false } });
      for (const earlier of [
        undefined,
        { status: "success", startedAt: iso(-5000), completedAt: iso(-4000) },
        { status: "success", startedAt: iso(-2000), completedAt: iso(10) },
      ]) {
        backup = earlier;
        const status = await read();
        expect(status).toMatchObject({ active: { BackupFailure: true, BackupUnknown: true } });
        expect(status).not.toHaveProperty("signals.backupFailure");
        expect(status).not.toHaveProperty("signals.backupStale");
        expect(published).toContain("BackupFailure");
        expect(published).not.toContain("backupFailure");
        expect(changes).toEqual(["firing"]);
      }
      backup = { status: "success", startedAt: iso(1000), completedAt: iso(3000) };
      expect(await read()).toMatchObject({
        active: { BackupFailure: false, BackupUnknown: false },
        signals: { backupFailure: 0, backupStale: 0 },
      });
      expect(changes).toEqual(["firing", "resolved"]);
    } finally {
      expect(dirname(directory)).toBe(tmpdir());
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("writes a private dashboard, bounds output, and recovers from OCI and scrape failures", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nc-monitor-test-"));
    try {
      let offline = false,
        sinkBroken = true;
      const payloads: unknown[] = [];
      const events: unknown[] = [];
      const operations = createOperations();
      let now = Date.parse("2026-10-15T00:00:00.000Z");
      const collector = createCollector(
        { compartmentId: "ocid1.compartment.oc1..fixture", directory },
        {
          now: () => now,
          async scrape() {
            if (offline) throw new Error("private-scrape-canary");
            operations.gauge("databaseReady", 1);
            return operations.snapshot();
          },
          async context() {
            return {
              edgeAvailable: true,
              diskUsedPercent: 10,
              backup: {
                status: "success",
                startedAt: "2026-10-15T00:00:00.000Z",
                completedAt: "2026-10-15T00:00:00.000Z",
              },
              backupMaxAgeSeconds: 3600,
            };
          },
          async publish(payload) {
            payloads.push(payload);
            if (sinkBroken) throw new Error("private-oci-canary");
          },
          event: (event) => events.push(event),
        },
      );
      const tick = async () => {
        await collector.tick(now);
        now += 60_000;
        return JSON.parse(await readFile(join(directory, "status.json"), "utf8")) as unknown;
      };
      expect(await tick()).not.toHaveProperty("signals.requests");
      expect(await readFile(join(directory, "dashboard.html"), "utf8")).toContain(
        "Cloud export: unavailable",
      );
      sinkBroken = false;
      const idle = await tick();
      expect(idle).toHaveProperty("signals.requests", 0);
      expect(idle).not.toHaveProperty("signals.meanProviderLatencyMs");
      expect(idle).not.toHaveProperty("signals.meanHttpLatencyMs");
      offline = true;
      const missing = await tick();
      expect(missing).not.toHaveProperty("signals.databaseReady");
      expect(missing).not.toHaveProperty("signals.rssBytes");
      expect(missing).not.toHaveProperty("signals.serverFailures");
      await tick();
      await tick();
      expect(await readFile(join(directory, "dashboard.html"), "utf8")).toContain(
        "ApiUnavailable: FIRING",
      );
      offline = false;
      const status = await tick();
      expect(status).toHaveProperty("active.ApiUnavailable", false);
      expect(status).not.toHaveProperty("signals.requests");
      expect(events).toContainEqual({ event: "monitor_export", state: "failed" });
      expect(events).toContainEqual({ event: "monitor_export", state: "recovered" });
      expect(events).toContainEqual({ event: "alert", alert: "ApiUnavailable", state: "resolved" });
      expect(JSON.stringify([events, payloads, status])).not.toContain("canary");
    } finally {
      expect(dirname(directory)).toBe(tmpdir());
      await rm(directory, { recursive: true, force: true });
    }
  });
});
