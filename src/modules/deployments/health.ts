import { getInstanceRow } from "../projects/instances";
import { getDatabase } from "../../config/database";
import { auditLog, logger } from "../../shared/logger";
import { randomUUID } from "crypto";
import { INSTANCE_SELECT, MIN_HEALTH_INTERVAL_S, rowToInstance, type InstanceRow } from "../projects/types";
import { enqueueNotificationTx, sendNotificationEmail } from "../notifications/operations";
import { healthFailureEvent } from "../notifications/events";
import { cancelEvent } from "../notifications/push/outbox";
import type { StackportNotification } from "../notifications/types";
import { getProjectHealthCheckDomain } from "../ingress/domains";
import { isSettling, settled } from "./settling";

const PROBE_TIMEOUT_MS = 10_000;

/** Failures in a row before a project counts as down and its alert goes out. One can be a blip, or a restart nobody waited for. */
export const FAILURES_UNTIL_DOWN = 2;
/** The next look at a project whose check just failed, or is still starting. Its own interval may be half an hour. */
const RECHECK_MS = 30_000;
const SETTLING_RECHECK_MS = 10_000;
/** While a project is down it is checked at least this often, so its recovery shows. */
const DOWN_RECHECK_MS = 60_000;
/** A project with no result yet is checked this soon after its check is set up. */
const FIRST_CHECK_MS = 3_000;
/** After Stackport starts, every project is checked once, this far apart. */
const BOOT_STAGGER_MS = 300;

// Tags outbound health-check requests so nginx metrics can identify and
// exclude this self-generated traffic reliably — the server's own public IP
// isn't always known (see getServerIps() in routes/metrics.ts), but the UA is.
export const HEALTH_CHECK_USER_AGENT = "Stackport-HealthCheck/1.0";

interface HealthTargetRow {
  id: number;
  paused: number;
  health_check_endpoint: string | null;
  health_check_domain_id: number | null;
}

/** Whether a project is checked on a timer: it has a path, a domain and an interval. Without one of them it is not checked, whatever the others say. */
export function isHealthChecked(row: HealthTargetRow & { health_check_interval_s: number }): boolean {
  return row.health_check_interval_s >= MIN_HEALTH_INTERVAL_S && healthCheckUrl({ ...row, paused: 0 }) !== null;
}

/** The URL a project's health check fetches, or null when it has none (no endpoint, no
 *  domain, or paused). Periodic monitoring additionally needs an interval (schedule);
 *  "Check now" and the post-deploy check (verifyDeployHealth) don't. */
export function healthCheckUrl(row: HealthTargetRow): string | null {
  if (row.paused || !row.health_check_endpoint) return null;
  const domain = getProjectHealthCheckDomain(row.id, row.health_check_domain_id);
  if (!domain) return null;
  return `${domain.useSsl ? "https" : "http"}://${domain.domain}${row.health_check_endpoint}`;
}

export interface HealthProbe {
  status: "up" | "down";
  responseMs: number | null;
}

export async function probeHealth(url: string): Promise<HealthProbe> {
  const start = Date.now();
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": HEALTH_CHECK_USER_AGENT },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return { status: response.ok ? "up" : "down", responseMs: Date.now() - start };
  } catch {
    return { status: "down", responseMs: null };
  }
}

export class HealthChecker {
  private timers = new Map<number, NodeJS.Timeout>();
  private rechecks = new Map<number, NodeJS.Timeout>();
  private inFlight = new Set<number>();
  private resultListeners = new Set<(id: number) => void>();

  constructor(private readonly probe = probeHealth) {}

  start(): void {
    const rows = getDatabase()
      .prepare(
        `${INSTANCE_SELECT}
         WHERE i.paused = 0 AND i.health_check_interval_s >= ? AND i.health_check_endpoint IS NOT NULL
           AND EXISTS (SELECT 1 FROM project_domains pd WHERE pd.instance_id = i.id)`
      )
      .all(MIN_HEALTH_INTERVAL_S) as InstanceRow[];

    rows.forEach((row, index) => {
      this.schedule(rowToInstance(row));
      this.checkIn(row.id, FIRST_CHECK_MS + index * BOOT_STAGGER_MS);
    });
  }

  /** Called after each recorded result. Returns an unsubscribe function. */
  onResult(listener: (id: number) => void): () => void {
    this.resultListeners.add(listener);
    return () => { this.resultListeners.delete(listener); };
  }

  /** One extra check, besides the ones on the project's own interval; a later call replaces an earlier one. */
  private checkIn(id: number, ms: number): void {
    clearTimeout(this.rechecks.get(id));
    const timer = setTimeout(() => { this.rechecks.delete(id); this.run(id); }, ms);
    timer.unref();
    this.rechecks.set(id, timer);
  }

  private run(id: number): void {
    void this.check(id).catch(() => logger.error({ projectId: id }, "health-check.commit-failed"));
  }

  /** Checks one explicitly selected domain per project, independent of routing. */
  schedule(project: { id: number; lastStatus?: string; healthCheckDomainId: number | null; healthCheckEndpoint: string | null; healthCheckIntervalS: number; paused?: boolean }): void {
    this.unschedule(project.id);
    if (project.paused) return;
    const domain = getProjectHealthCheckDomain(project.id, project.healthCheckDomainId);
    if (!domain || !project.healthCheckEndpoint || project.healthCheckIntervalS < MIN_HEALTH_INTERVAL_S) return;
    const ms = project.healthCheckIntervalS * 1000;
    const timer = setInterval(() => this.run(project.id), ms);
    this.timers.set(project.id, timer);
    if (project.lastStatus === "unknown") this.checkIn(project.id, FIRST_CHECK_MS);
  }

  unschedule(id: number): void {
    const t = this.timers.get(id);
    if (t) { clearInterval(t); this.timers.delete(id); }
    clearTimeout(this.rechecks.get(id));
    this.rechecks.delete(id);
  }

  /** A project's containers were replaced or restarted: the last result was about the old ones, so it is dropped and the check runs now. */
  async containersChanged(id: number): Promise<void> {
    const row = getInstanceRow(id);
    if (!row || !healthCheckUrl(row)) return;
    getDatabase().prepare("UPDATE project_instances SET last_status='unknown' WHERE id=? AND last_status='up'").run(id);
    await this.check(id);
  }

  async check(id: number): Promise<void> {
    if (this.inFlight.has(id)) return;
    this.inFlight.add(id);
    try { await this.checkOnce(id); }
    finally { this.inFlight.delete(id); }
  }

  private async checkOnce(id: number): Promise<void> {
    const db = getDatabase();
    const row = getInstanceRow(id);
    const url = row ? healthCheckUrl(row) : null;
    if (!row || !url) return;

    // A monotonic DB ticket orders overlapping probes even if two processes start
    // in the same millisecond. No transaction is held during the HTTP probe.
    const started = db.transaction(() => {
      const current = db.prepare("SELECT health_probe_started_at_ms FROM project_instances WHERE id=?").get(id) as { health_probe_started_at_ms: number } | undefined;
      if (!current) return null;
      const ticket = Math.max(Date.now(), current.health_probe_started_at_ms + 1);
      db.prepare("UPDATE project_instances SET health_probe_started_at_ms=? WHERE id=?").run(ticket, id);
      return ticket;
    }).immediate();
    if (started === null) return;
    const { status, responseMs } = await this.probe(url);

    const now = new Date().toISOString();
    if (status === "up") settled(id);
    const settling = status === "down" && isSettling(id, row.deploy_health_grace_s ?? 60);
    const transition = db.transaction((): { event?: StackportNotification; name: string; failures: number; intervalMs: number } | null => {
      const current = db.prepare(`${INSTANCE_SELECT} WHERE i.id = ?`).get(id) as (InstanceRow & { health_incident_key: string | null; health_probe_started_at_ms: number }) | undefined;
      if (!current || healthCheckUrl(current) !== url || current.health_probe_started_at_ms !== started) return null;
      let incident = current.health_incident_key;
      let event: StackportNotification | undefined;
      // An app that is still starting has not failed: the result is "not known yet", and the count stays where it was.
      const failures = status === "up" ? 0 : settling ? current.health_failures : current.health_failures + 1;
      const recorded = settling && current.health_failures === 0 ? "unknown" : status;
      if (failures >= FAILURES_UNTIL_DOWN && current.health_failures < FAILURES_UNTIL_DOWN) {
        incident = `health_check:${id}:${randomUUID()}`;
        event = healthFailureEvent(rowToInstance(current).name, url, responseMs, id, incident, now);
        enqueueNotificationTx(db, event);
      } else if (status === "up" && incident) {
        cancelEvent(db, incident, "health_incident_resolved");
        incident = null;
      }
      db.prepare(`UPDATE project_instances SET last_status=?, last_response_ms=?, last_checked_at=?, updated_at=?,
        health_failures=?, health_incident_key=?, health_probe_started_at_ms=? WHERE id=?`).run(recorded, responseMs, now, now, failures, incident, started, id);
      return { event, name: rowToInstance(current).name, failures, intervalMs: current.health_check_interval_s * 1000 };
    }).immediate();
    if (!transition) return;

    auditLog("system", "project.health-check", transition.name, status === "up" ? "ok" : "fail", {
      responseMs,
      url,
    });

    if (transition.event) void sendNotificationEmail(transition.event);
    if (status === "down" && this.timers.has(id)) {
      const wait = settling ? SETTLING_RECHECK_MS : transition.failures < FAILURES_UNTIL_DOWN ? RECHECK_MS : DOWN_RECHECK_MS;
      if (wait < transition.intervalMs) this.checkIn(id, wait);
    }
    for (const listener of this.resultListeners) {
      try { listener(id); } catch (err) { logger.warn({ err }, "health-check.listener-failed"); }
    }
  }

  stop(): void {
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
    for (const t of this.rechecks.values()) clearTimeout(t);
    this.rechecks.clear();
  }
}

export const healthChecker = new HealthChecker();
