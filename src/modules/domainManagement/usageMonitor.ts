import { getDatabase } from "../../config/database";
import { logger } from "../../shared/logger";
import { enqueueNotificationTx, sendNotificationEmail } from "../notifications/operations";
import type { StackportNotification } from "../notifications/types";
import { DomainManagementError } from "./provider";
import { activeHostinger, hostingerSettingsRow, type TrafficUsage } from "./settings";

const thresholds = [50, 75, 90];
const MAX_SAMPLE_INTERVAL_MS = 24 * 60 * 60_000;

function coveredTraffic(usage: Record<string, number> | undefined, start: Date, now: Date, direction: string) {
  const samples = Object.entries(usage ?? {}).map(([stamp, bytes]) => ({ time: Number(stamp) * 1000, bytes }))
    .filter(({ time }) => time >= +start && time <= +now).sort((a, b) => a.time - b.time);
  const first = samples[0]?.time;
  const last = samples.at(-1)?.time;
  const intervals = samples.slice(1).map((sample, i) => sample.time - samples.at(i)!.time).sort((a, b) => a - b);
  const typicalInterval = intervals.at(Math.floor((intervals.length - 1) / 2));
  // Hostinger's metrics response has no coverage field. Infer cadence from timestamps and allow jitter, but never assume a gap larger than a day is covered.
  const allowance = Math.min(MAX_SAMPLE_INTERVAL_MS, (typicalInterval ?? 0) * 1.5);
  if (first === undefined || last === undefined || allowance <= 0 || first - +start > allowance || +now - last > allowance || intervals.some((interval) => interval <= 0 || interval > allowance)) {
    throw new DomainManagementError(503, `Incomplete Hostinger ${direction} traffic coverage for the current UTC month.`);
  }
  return { first, last, bytes: samples.reduce((total, sample) => total + sample.bytes, 0) };
}

async function collect(): Promise<void> {
  const settings = hostingerSettingsRow();
  if (!settings.enabled || !settings.secret_enc || !settings.vps_id) return;
  const vpsId = settings.vps_id;
  try {
    const { client } = activeHostinger(settings);
    const now = new Date();
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const [server, metrics] = await Promise.all([client.vps(vpsId), client.usage(vpsId, start, now)]);
    const incoming = coveredTraffic(metrics.incoming_traffic?.usage, start, now, "incoming");
    const outgoing = coveredTraffic(metrics.outgoing_traffic?.usage, start, now, "outgoing");
    const coverageFrom = Math.max(incoming.first, outgoing.first);
    const coverageThrough = Math.min(incoming.last, outgoing.last);
    if (coverageFrom >= coverageThrough) throw new DomainManagementError(503, "Hostinger incoming and outgoing traffic samples do not cover a common period.");
    const usage: TrafficUsage = { hostname: server.hostname, period: start.toISOString().slice(0, 7), observedAt: now.toISOString(),
      incomingBytes: incoming.bytes, outgoingBytes: outgoing.bytes, allowanceBytes: server.bandwidth * 1_000_000,
      coverage: { from: new Date(coverageFrom).toISOString(), through: new Date(coverageThrough).toISOString() } };
    const percent = (usage.incomingBytes + usage.outgoingBytes) * 100 / usage.allowanceBytes;
    const db = getDatabase();
    const events = db.transaction(() => {
      const updated = db.prepare("UPDATE hostinger_settings SET usage_json = ?, usage_error = NULL WHERE id = 1 AND revision = ?").run(JSON.stringify(usage), settings.revision);
      const notifications: StackportNotification[] = [];
      if (!updated.changes) return notifications;
      for (const threshold of thresholds) {
        if (percent < threshold) break;
        if (!db.prepare("INSERT OR IGNORE INTO hostinger_quota_alerts (vps_id, period, threshold) VALUES (?, ?, ?)").run(vpsId, usage.period, threshold).changes) continue;
        const title = `Hostinger VPS traffic reached ${threshold}%`;
        const body = `Estimated monthly bandwidth usage is ${percent.toFixed(1)}% of the allowance for VPS ${vpsId}.`;
        const event: StackportNotification = { type: "hostinger_traffic_quota", eventKey: `hostinger_traffic_quota:${vpsId}:${usage.period}:${threshold}`,
          severity: threshold >= 90 ? "error" : "warning", title, body, url: "/settings/domains?domainTab=hostinger", createdAt: usage.observedAt,
          email: { subject: title, html: `<p>${body}</p>` } };
        enqueueNotificationTx(db, event);
        notifications.push(event);
      }
      return notifications;
    })();
    await Promise.all(events.map(sendNotificationEmail));
  } catch (error) {
    const message = error instanceof DomainManagementError ? error.message : "Hostinger traffic collection failed.";
    getDatabase().prepare("UPDATE hostinger_settings SET usage_error = ? WHERE id = 1 AND revision = ?").run(message, settings.revision);
    logger.warn({ message }, "hostinger.usage-failed");
  }
}

export class HostingerUsageMonitor {
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;

  refresh(): Promise<void> {
    this.inFlight ??= collect().catch(() => { logger.warn("hostinger.usage-monitor-failed"); }).finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.refresh(); }, 30 * 60_000);
    this.timer.unref();
    void this.refresh();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }
}

export const hostingerUsageMonitor = new HostingerUsageMonitor();
