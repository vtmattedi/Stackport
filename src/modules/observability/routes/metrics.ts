/* eslint-disable security/detect-object-injection -- keys are month names, status codes, time buckets, methods and paths from a log line, held in prototype-free records (plainRecord), or a period that periodKeyOf has checked. */
import { Router } from "express";
import { DEPLOY_KINDS_SQL } from "../../actions/registry";
import { execFile } from "child_process";
import * as os from "os";
import { requireAuth } from "../../identity/middleware/session";
import { getDatabase } from "../../../config/database";
import { HEALTH_CHECK_USER_AGENT } from "../../deployments/health";
import { plainRecord } from "../../../shared/plainRecord";

const router = Router();
router.use(requireAuth);

const NGINX_LOG_SOURCE = "docker:stackport-nginx";
const CLEARED_AT_KEY = "nginx_traffic_cleared_at";

const NGINX_LOG_MONTHS: Record<string, number> = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
};

function parseNginxDate(timeLocal: string): Date | null {
  const m = timeLocal.match(/(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{4})/);
  if (!m) return null;
  const [, day, monStr, year, hour, min, sec, tz] = m;
  const month = NGINX_LOG_MONTHS[monStr];
  if (month === undefined) return null;
  const tzSign = tz[0] === "-" ? -1 : 1;
  const tzH = parseInt(tz.slice(1, 3), 10);
  const tzM = parseInt(tz.slice(3, 5), 10);
  const tzOffsetMs = tzSign * (tzH * 60 + tzM) * 60000;
  const utcMs = Date.UTC(parseInt(year, 10), month, parseInt(day, 10), parseInt(hour, 10), parseInt(min, 10), parseInt(sec, 10)) - tzOffsetMs;
  return new Date(utcMs);
}

const MIN_DEPLOY_DAYS = 1;
const MAX_DEPLOY_DAYS = 90;

function clampDays(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 30;
  return Math.min(Math.max(n, MIN_DEPLOY_DAYS), MAX_DEPLOY_DAYS);
}

/** `?projects=1,2,3` → those ids; absent or empty → null (every project). */
function parseProjectIds(value: unknown): number[] | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const ids = value.split(",").map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0);
  return ids.length > 0 ? ids : null;
}

router.get("/", (req, res) => {
  const db = getDatabase();
  const days = clampDays(req.query.days);
  const hours = typeof req.query.hours === "string" ? Number(req.query.hours) : NaN;
  const windowArg = Number.isFinite(hours) ? `-${Math.min(MAX_DEPLOY_DAYS * 24, Math.max(1, hours))} hours` : `-${days} days`;
  const projectIds = parseProjectIds(req.query.projects);
  // Ids are validated integers, so inlining them is safe and keeps every query a single prepare.
  const deployScope = `${projectIds ? ` AND instance_id IN (${projectIds.join(",")})` : ""} AND kind IN (${DEPLOY_KINDS_SQL})`;
  const projectScope = projectIds ? ` AND i.id IN (${projectIds.join(",")})` : "";

  // Deploy stats: grouped by day + status, over the requested window
  const deployRows = db.prepare(`
    SELECT date(started_at) AS day, status, COUNT(*) AS cnt
    FROM actions
    WHERE datetime(started_at) >= datetime('now', ?)${deployScope}
    GROUP BY day, status
    ORDER BY day ASC
  `).all(windowArg) as Array<{ day: string; status: string; cnt: number }>;

  const byDayMap: Record<string, { date: string; success: number; failed: number }> = {};
  for (const r of deployRows) {
    byDayMap[r.day] ??= { date: r.day, success: 0, failed: 0 };
    if (r.status === "success") byDayMap[r.day].success += r.cnt;
    else if (r.status === "failed") byDayMap[r.day].failed += r.cnt;
  }

  const totalDeploys = (db.prepare(`SELECT COUNT(*) AS c FROM actions WHERE datetime(started_at) >= datetime('now', ?)${deployScope}`).get(windowArg) as { c: number }).c;
  const successDeploys = (db.prepare(`SELECT COUNT(*) AS c FROM actions WHERE status = 'success' AND datetime(started_at) >= datetime('now', ?)${deployScope}`).get(windowArg) as { c: number }).c;
  const failedDeploys = (db.prepare(`SELECT COUNT(*) AS c FROM actions WHERE status = 'failed' AND datetime(started_at) >= datetime('now', ?)${deployScope}`).get(windowArg) as { c: number }).c;

  const recentFailedDeploys = db.prepare(`
    SELECT pd.id, pd.instance_id, CASE WHEN p.primary_instance_id = i.id THEN p.name ELSE p.name || ' · ' || i.name END AS project_name, pd.started_at AS created_at
    FROM actions pd
    JOIN project_instances i ON i.id = pd.instance_id
    JOIN projects p ON p.id = i.project_id
    WHERE pd.status = 'failed' AND datetime(pd.started_at) >= datetime('now', ?)${deployScope.replace("instance_id", "pd.instance_id").replace("kind", "pd.kind")}
    ORDER BY pd.started_at DESC
    LIMIT 10
  `).all(windowArg) as Array<{ id: string; instance_id: number; project_name: string; created_at: string }>;

  // Health check stats from projects — a live snapshot of current status, not
  // windowed by period: there's no history of past checks to filter, only the
  // latest result per project.
  const healthProjects = db.prepare(`
    SELECT i.id AS id, CASE WHEN p.primary_instance_id = i.id THEN p.name ELSE p.name || ' · ' || i.name END AS name, i.last_status, i.last_checked_at, i.last_response_ms
    FROM project_instances i JOIN projects p ON p.id = i.project_id
    WHERE i.health_check_interval_s > 0${projectScope}
    ORDER BY name ASC
  `).all() as Array<{ id: number; name: string; last_status: string; last_checked_at: string | null; last_response_ms: number | null }>;

  // Notification log stats, scoped to the same window as deploys
  const notifTotal = (db.prepare("SELECT COUNT(*) AS c FROM notification_logs WHERE sent_at >= datetime('now', ?)").get(windowArg) as { c: number }).c;
  const notifSuccess = (db.prepare("SELECT COUNT(*) AS c FROM notification_logs WHERE result = 'ok' AND sent_at >= datetime('now', ?)").get(windowArg) as { c: number }).c;

  res.json({
    deploys: {
      total: totalDeploys,
      success: successDeploys,
      failed: failedDeploys,
      byDay: Object.values(byDayMap),
      recentFailures: recentFailedDeploys.map((r) => ({
        id: r.id,
        projectId: r.instance_id,
        projectName: r.project_name,
        createdAt: r.created_at,
      })),
    },
    healthChecks: {
      projects: healthProjects.map((p) => ({
        id: p.id,
        name: p.name,
        status: p.last_status,
        lastCheckedAt: p.last_checked_at,
        lastResponseMs: p.last_response_ms,
      })),
    },
    notifications: {
      total: notifTotal,
      success: notifSuccess,
      failed: notifTotal - notifSuccess,
    },
  });
});

const BOT_UA_RE = /bot|crawler|spider|slurp|googlebot|bingbot|yandex|baidu|duckduckgo|facebookexternalhit|ahrefsbot|semrushbot|mj12bot/i;

function pct(sortedArr: number[], p: number): number {
  const idx = Math.ceil((p / 100) * sortedArr.length) - 1;
  return sortedArr[Math.max(0, idx)];
}

export interface ParsedNginxLine {
  ip: string; date: Date | null; method: string; path: string; status: number; bytes: number;
  ua: string | null; host: string | null; requestTimeMs: number | null;
}

export function parseNginxLine(line: string): ParsedNginxLine | null {
  // Extended stackport format: ...'"agent" "host" rt'
  const ext = line.match(/^(\S+) - \S+ \[([^\]]+)\] "(\S+) (\S+)[^"]*" (\d+) (\d+) "[^"]*" "([^"]*)" "([^"]*)" (\S+)/);
  if (ext) {
    const [, ip, timeLocal, method, path, status, bytes, ua, host, rtStr] = ext;
    const rt = rtStr === "-" ? null : parseFloat(rtStr);
    return {
      ip, date: parseNginxDate(timeLocal), method, path,
      status: parseInt(status, 10), bytes: parseInt(bytes, 10),
      ua: ua || null, host: host === "-" ? null : host,
      requestTimeMs: rt != null && !isNaN(rt) ? Math.round(rt * 1000) : null,
    };
  }
  // Standard combined format
  const m = line.match(/^(\S+) - \S+ \[([^\]]+)\] "(\S+) (\S+)[^"]*" (\d+) (\d+) "[^"]*" "([^"]*)"/);
  if (m) {
    const [, ip, timeLocal, method, path, status, bytes, ua] = m;
    return {
      ip, date: parseNginxDate(timeLocal), method, path,
      status: parseInt(status, 10), bytes: parseInt(bytes, 10),
      ua: ua || null, host: null, requestTimeMs: null,
    };
  }
  const f = line.match(/^(\S+) - \S+ \[([^\]]+)\] "(\S+) (\S+)[^"]*" (\d+) (\d+)/);
  if (!f) return null;
  const [, ip, timeLocal, method, path, status, bytes] = f;
  return {
    ip, date: parseNginxDate(timeLocal), method, path,
    status: parseInt(status, 10), bytes: parseInt(bytes, 10),
    ua: null, host: null, requestTimeMs: null,
  };
}

const PERIOD_HOURS: Record<string, number> = { "24h": 24, "7d": 168, "30d": 720 };
const TAIL_BYTES: Record<string, number> = { "24h": 2_000_000, "7d": 10_000_000, "30d": 30_000_000 };

/** The requested period when it is one of ours. `in` would also accept inherited names such as `constructor`. */
export function periodKeyOf(value: unknown): string {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PERIOD_HOURS, value) ? value : "24h";
}

function getServerIps(): Set<string> {
  const ips = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
  for (const iface of Object.values(os.networkInterfaces())) {
    for (const addr of (iface ?? [])) ips.add(addr.address);
  }
  // Health checks hit public domains that route back through nginx, so the logged
  // source is the server's public IP (NAT'd by the cloud provider), which
  // os.networkInterfaces() never shows. Every request carrying the health-check user
  // agent came from this server, so its source IP is learned from the logs instead.
  for (const ip of learnedSelfIps) ips.add(ip);
  return ips;
}

/** Source IPs seen on Stackport's own health-check requests (see getServerIps). */
const learnedSelfIps = new Set<string>();
const MAX_LEARNED_SELF_IPS = 16;

function learnSelfIp(entry: { ip: string; ua?: string | null }): void {
  if (entry.ua === HEALTH_CHECK_USER_AGENT && learnedSelfIps.size < MAX_LEARNED_SELF_IPS) learnedSelfIps.add(entry.ip);
}

interface DomainAgg {
  requests: number;
  errors: number;
  bytes: number;
  rts: number[];
  statusCodes: Record<string, number>;
  pathCounts: Record<string, number>;
  methodCounts: Record<string, number>;
  tsStats: Record<string, TsBucket>;
  ips: Set<string>;
  botRequests: number;
}

/** One time-series bucket. `errors` counts every 4xx/5xx; `serverErrors` is the 5xx share of it. */
interface TsBucket { count: number; errors: number; serverErrors: number }

function buildNginxStats(
  content: string,
  isPartial: boolean,
  periodHours: number,
  excludeIps: Set<string>,
  excludeSelf: boolean,
  excludeHost?: string,
  hosts?: ReadonlySet<string>,
) {
  const lines = content.split("\n").filter(Boolean);
  const startIdx = isPartial ? 1 : 0;

  let latestAt: Date | null = null;
  const now = Date.now();
  const periodMs = periodHours * 3600 * 1000;
  const periodStart = now - periodMs;
  const granularity: "hour" | "day" = periodHours <= 24 ? "hour" : "day";

  const statusCodes = plainRecord<number>();
  const pathCounts = plainRecord<number>();
  const tsStats = plainRecord<TsBucket>();
  const domainMap = new Map<string, DomainAgg>();
  const methodCounts = plainRecord<number>();
  const uniqueIps = new Set<string>();
  let totalRequests = 0;
  let totalBytes = 0;
  let botRequests = 0;
  let hasExtendedFormat = false;
  const allRts: number[] = [];

  function buildTimeSeries(stats: Record<string, TsBucket>) {
    const series: Array<{ ts: string } & TsBucket> = [];
    if (granularity === "hour") {
      for (let h = periodHours - 1; h >= 0; h--) {
        const d = new Date(now - h * 3600 * 1000);
        const key = d.toISOString().slice(0, 13);
        const s = stats[key] ?? { count: 0, errors: 0, serverErrors: 0 };
        series.push({ ts: key + ":00", ...s });
      }
    } else {
      const days = Math.ceil(periodHours / 24);
      for (let d = days - 1; d >= 0; d--) {
        const date = new Date(now - d * 86_400_000);
        const key = date.toISOString().slice(0, 10);
        const s = stats[key] ?? { count: 0, errors: 0, serverErrors: 0 };
        series.push({ ts: key, ...s });
      }
    }
    return series;
  }

  for (let i = startIdx; i < lines.length; i++) {
    const entry = parseNginxLine(lines[i]);
    if (!entry) continue;
    learnSelfIp(entry);
    if (excludeIps.has(entry.ip)) continue;
    if (excludeSelf && entry.ua === HEALTH_CHECK_USER_AGENT) continue;
    const host = entry.host?.toLowerCase();
    if (excludeHost && host === excludeHost) continue;
    if (hosts && (!host || !hosts.has(host))) continue;
    if (entry.host) hasExtendedFormat = true;
    if (!entry.date || entry.date.getTime() < periodStart) continue;

    if (!latestAt || entry.date > latestAt) latestAt = entry.date;
    totalRequests++;
    totalBytes += entry.bytes;
    uniqueIps.add(entry.ip);

    const codeKey = String(entry.status);
    statusCodes[codeKey] = (statusCodes[codeKey] ?? 0) + 1;
    methodCounts[entry.method] = (methodCounts[entry.method] ?? 0) + 1;

    const isError = entry.status >= 400;
    const isServerError = entry.status >= 500;
    const isBot = !!entry.ua && BOT_UA_RE.test(entry.ua);
    if (isBot) botRequests++;
    if (entry.requestTimeMs != null) allRts.push(entry.requestTimeMs);

    const tsKey = granularity === "hour"
      ? entry.date.toISOString().slice(0, 13)
      : entry.date.toISOString().slice(0, 10);
    const ts = tsStats[tsKey] ?? (tsStats[tsKey] = { count: 0, errors: 0, serverErrors: 0 });
    ts.count++;
    if (isError) ts.errors++;
    if (isServerError) ts.serverErrors++;

    const cleanPath = entry.path ? entry.path.split("?")[0] : null;
    if (cleanPath) pathCounts[cleanPath] = (pathCounts[cleanPath] ?? 0) + 1;

    if (host) {
      let ds = domainMap.get(host);
      if (!ds) {
        ds = { requests: 0, errors: 0, bytes: 0, rts: [], statusCodes: plainRecord<number>(), pathCounts: plainRecord<number>(), methodCounts: plainRecord<number>(), tsStats: plainRecord<TsBucket>(), ips: new Set(), botRequests: 0 };
        domainMap.set(host, ds);
      }
      ds.requests++;
      ds.bytes += entry.bytes;
      ds.ips.add(entry.ip);
      if (isBot) ds.botRequests++;
      if (isError) ds.errors++;
      if (entry.requestTimeMs != null) ds.rts.push(entry.requestTimeMs);
      ds.statusCodes[codeKey] = (ds.statusCodes[codeKey] ?? 0) + 1;
      ds.methodCounts[entry.method] = (ds.methodCounts[entry.method] ?? 0) + 1;
      if (cleanPath) ds.pathCounts[cleanPath] = (ds.pathCounts[cleanPath] ?? 0) + 1;
      const dts = ds.tsStats[tsKey] ?? (ds.tsStats[tsKey] = { count: 0, errors: 0, serverErrors: 0 });
      dts.count++;
      if (isError) dts.errors++;
      if (isServerError) dts.serverErrors++;
    }
  }

  const timeSeries = buildTimeSeries(tsStats);

  const topPaths = Object.entries(pathCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([path, count]) => ({ path, count }));

  const errorCount = Object.entries(statusCodes)
    .filter(([code]) => parseInt(code, 10) >= 400)
    .reduce((sum, [, c]) => sum + c, 0);

  const domains = Array.from(domainMap.entries())
    .map(([host, ds]) => {
      const sorted = [...ds.rts].sort((a, b) => a - b);
      const avgRtMs = sorted.length > 0 ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length) : null;
      const domainTopPaths = Object.entries(ds.pathCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([path, count]) => ({ path, count }));
      return {
        host,
        requests: ds.requests,
        errors: ds.errors,
        bytes: ds.bytes,
        avgRtMs,
        p50ResponseMs: sorted.length > 0 ? pct(sorted, 50) : null,
        p95ResponseMs: sorted.length > 0 ? pct(sorted, 95) : null,
        uniqueIps: ds.ips.size,
        botRequests: ds.botRequests,
        statusCodes: ds.statusCodes,
        methodCounts: ds.methodCounts,
        topPaths: domainTopPaths,
        timeSeries: buildTimeSeries(ds.tsStats),
      };
    })
    .sort((a, b) => b.requests - a.requests);

  allRts.sort((a, b) => a - b);

  return {
    latestAt: latestAt?.toISOString() ?? null,
    totalRequests,
    errorRate: totalRequests > 0 ? errorCount / totalRequests : 0,
    statusCodes,
    topPaths,
    timeSeries,
    granularity,
    domains,
    bytesTotal: totalBytes,
    uniqueIps: uniqueIps.size,
    botRequests,
    methodCounts,
    p50ResponseMs: allRts.length > 0 ? pct(allRts, 50) : null,
    p95ResponseMs: allRts.length > 0 ? pct(allRts, 95) : null,
    hasExtendedFormat,
  };
}

export type NginxStats = ReturnType<typeof buildNginxStats>;

/** Counts one nginx access-log chunk: totals, status codes, methods, top paths, per-domain and time-series. */
export function parseNginxContent(content: string, isPartial: boolean, periodHours: number, excludeIps: Set<string>, excludeSelf: boolean, excludeHost?: string, hosts?: ReadonlySet<string>): NginxStats {
  return buildNginxStats(content, isPartial, periodHours, excludeIps, excludeSelf, excludeHost?.toLowerCase(), hosts);
}

/** What the traffic numbers actually cover: the oldest log entry read, whether the read
 *  was cut short by the line or byte cap (so older traffic in the period is missing),
 *  and the Clear cutoff if one applies. */
export interface LogCoverage {
  oldestAt: string | null;
  capped: boolean;
  clearedAt: string | null;
}

const LOG_LINE_CAP = 20_000;

function oldestEntryAt(content: string): string | null {
  for (const line of content.split("\n")) {
    const entry = line ? parseNginxLine(line) : null;
    if (entry?.date) return entry.date.toISOString();
  }
  return null;
}

function readNginxLog(periodHours: number, bytes: number, cb: (err: Error | null, stdout: string, coverage: LogCoverage) => void): void {
  const row = getDatabase().prepare("SELECT value FROM app_meta WHERE key = ?").get(CLEARED_AT_KEY) as { value: string } | undefined;
  const cutoff = row ? Date.parse(row.value) : 0;
  const since = new Date(Math.max(Date.now() - periodHours * 3600_000, Number.isFinite(cutoff) ? cutoff : 0)).toISOString();
  // Official nginx writes access logs to stdout and errors to stderr. Reading the
  // Docker API works as the app user without host log permissions or sudo.
  const clearedAt = row && cutoff > Date.now() - periodHours * 3600_000 ? row.value : null;
  execFile("docker", ["logs", "--since", since, "--tail", String(LOG_LINE_CAP), "stackport-nginx"],
    { timeout: 15_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      if (err) { cb(new Error("Cannot read stackport-nginx Docker logs. Check the container and Docker access."), "", { oldestAt: null, capped: false, clearedAt }); return; }
      // Preserve complete lines when bounding the returned window.
      const content = Buffer.from(stdout);
      const byteCapped = content.length > bytes;
      const tail = byteCapped ? content.subarray(content.length - bytes).toString("utf8") : stdout;
      const text = byteCapped ? tail.slice(tail.indexOf("\n") + 1) : tail;
      const lineCapped = stdout.split("\n").filter(Boolean).length >= LOG_LINE_CAP;
      cb(null, text, { oldestAt: oldestEntryAt(text), capped: byteCapped || lineCapped, clearedAt });
    });
}

function trafficHosts(value: unknown, workloadOnly: boolean): Set<string> | undefined {
  if (typeof value === "string") return new Set(value.toLowerCase().split(",").filter(Boolean));
  if (!workloadOnly) return undefined;
  const domains = getDatabase().prepare("SELECT domain FROM project_domains").all() as Array<{ domain: string }>;
  return new Set(domains.map(({ domain }) => domain.toLowerCase()));
}

router.get("/nginx", (req, res) => {
  const periodKey = periodKeyOf(req.query.period);
  const periodHours = PERIOD_HOURS[periodKey]!;
  const tailBytes = TAIL_BYTES[periodKey]!;
  const serverIps = getServerIps();
  const excludeServerIp = req.query.excludeServerIp === "true";
  const excludeHealthChecks = req.query.excludeHealthChecks === "true";
  const excludeSelf = excludeServerIp || excludeHealthChecks;
  const excludeIps = excludeServerIp ? serverIps : new Set<string>();
  const excludeHost = typeof req.query.excludeHost === "string" ? req.query.excludeHost : undefined;

  const parse = (stdout: string, logPath: string, coverage: LogCoverage) =>
    res.json({
      available: true,
      logPath,
      period: periodKey,
      serverIps: Array.from(serverIps),
      coverage,
      ...parseNginxContent(stdout, false, periodHours, excludeIps, excludeSelf, excludeHost, trafficHosts(req.query.hosts, req.query.workloadOnly === "true")),
    });

  readNginxLog(periodHours, tailBytes, (err, stdout, coverage) => {
    if (err) { res.json({ available: false, error: err.message, serverIps: Array.from(serverIps) }); return; }
    parse(stdout, NGINX_LOG_SOURCE, coverage);
  });
});

interface NginxEntry {
  time: string;
  ip: string;
  method: string;
  path: string;
  status: number;
  bytes: number;
  ua: string | null;
  host: string | null;
  requestTimeMs: number | null;
}

export function extractNginxEntries(
  content: string,
  isPartial: boolean,
  periodHours: number,
  excludeIps: Set<string>,
  excludeSelf: boolean,
  hostFilter: string | undefined,
  limit: number,
  excludeHost?: string,
  hosts?: ReadonlySet<string>,
): { entries: NginxEntry[]; truncated: boolean; hasExtendedFormat: boolean } {
  const lines = content.split("\n").filter(Boolean);
  const startIdx = isPartial ? 1 : 0;

  const now = Date.now();
  const periodStart = now - periodHours * 3600 * 1000;

  const entries: NginxEntry[] = [];
  let hasExtendedFormat = false;
  let matched = 0;

  for (let i = lines.length - 1; i >= startIdx; i--) {
    const entry = parseNginxLine(lines[i]);
    if (!entry) continue;
    learnSelfIp(entry);
    if (excludeIps.has(entry.ip)) continue;
    if (excludeSelf && entry.ua === HEALTH_CHECK_USER_AGENT) continue;
    const host = entry.host?.toLowerCase();
    if (excludeHost && host === excludeHost) continue;
    if (hosts && (!host || !hosts.has(host))) continue;
    if (entry.host) hasExtendedFormat = true;
    if (!entry.date || entry.date.getTime() < periodStart) continue;
    if (hostFilter && host !== hostFilter) continue;

    matched++;
    if (entries.length < limit) {
      entries.push({
        time: entry.date.toISOString(),
        ip: entry.ip,
        method: entry.method,
        path: entry.path,
        status: entry.status,
        bytes: entry.bytes,
        ua: entry.ua,
        host: entry.host,
        requestTimeMs: entry.requestTimeMs,
      });
    }
  }

  return { entries, truncated: matched > entries.length, hasExtendedFormat };
}

router.get("/nginx/requests", (req, res) => {
  const periodKey = periodKeyOf(req.query.period);
  const periodHours = PERIOD_HOURS[periodKey]!;
  const tailBytes = TAIL_BYTES[periodKey]!;
  const serverIps = getServerIps();
  const excludeServerIp = req.query.excludeServerIp === "true";
  const excludeHealthChecks = req.query.excludeHealthChecks === "true";
  const excludeSelf = excludeServerIp || excludeHealthChecks;
  const excludeIps = excludeServerIp ? serverIps : new Set<string>();
  const hostFilter = typeof req.query.host === "string" ? req.query.host.toLowerCase() : undefined;
  const excludeHost = typeof req.query.excludeHost === "string" ? req.query.excludeHost.toLowerCase() : undefined;
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? "500"), 10) || 500, 1), 2000);

  const parse = (stdout: string, logPath: string, coverage: LogCoverage) =>
    res.json({
      available: true,
      logPath,
      period: periodKey,
      serverIps: Array.from(serverIps),
      coverage,
      ...extractNginxEntries(stdout, false, periodHours, excludeIps, excludeSelf, hostFilter, limit, excludeHost, trafficHosts(req.query.hosts, req.query.workloadOnly === "true")),
    });

  readNginxLog(periodHours, tailBytes, (err, stdout, coverage) => {
    if (err) { res.json({ available: false, error: err.message, serverIps: Array.from(serverIps) }); return; }
    parse(stdout, NGINX_LOG_SOURCE, coverage);
  });
});

// Clearing the Traffic view stores a cutoff; Docker owns and rotates its logs.
router.post("/nginx/clear", (_req, res) => {
  getDatabase().prepare(`INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`)
    .run(CLEARED_AT_KEY, new Date().toISOString());
  res.json({ ok: true });
});

export default router;
