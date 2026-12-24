/* eslint-disable security/detect-non-literal-fs-filename -- paths come from Stackport's own configuration (environment and data directories), never from request input. */
import fs from "fs";
import path from "path";
import { config } from "../config/env";

export interface AuditEntry {
  ts: string;
  actor: string;
  action: string;
  target: string;
  result: "ok" | "fail";
  meta?: Record<string, unknown>;
}

export interface AuditQuery {
  q?: string;
  actor?: string;
  action?: string;
  target?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface AuditResult {
  entries: AuditEntry[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const CAPACITY = 500;
const DISK_READ_LIMIT = 5_000;
/** Reads and connections, written many times an hour. They have a share of their own so they cannot push out what was changed. */
const ROUTINE = new Set([
  "mcp.tool", "system.logs-stream-open", "system.logs-stream-close", "system.container-logs", "status-stream.connect", "status-stream.disconnect",
]);
const auditLogPath = path.join(config.logDir, "audit.log");
const appLogPath = path.join(config.logDir, "app.log");
const changes: AuditEntry[] = [];
const routine: AuditEntry[] = [];
let loadedFromDisk = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAuditEntry(value: unknown): AuditEntry | null {
  if (!isRecord(value)) return null;

  const ts = value["ts"];
  const actor = value["actor"];
  const action = value["action"];
  const target = value["target"];
  const result = value["result"];
  const meta = value["meta"];

  if (
    typeof ts !== "string" ||
    typeof actor !== "string" ||
    typeof action !== "string" ||
    typeof target !== "string" ||
    (result !== "ok" && result !== "fail")
  ) {
    return null;
  }

  return {
    ts,
    actor,
    action,
    target,
    result,
    ...(isRecord(meta) ? { meta } : {}),
  };
}

function readJsonLines(filePath: string, onlyAuditRecords: boolean): AuditEntry[] {
  try {
    if (!fs.existsSync(filePath)) return [];

    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
    return lines
      .slice(-DISK_READ_LIMIT)
      .map((line) => {
        try {
          const parsed = JSON.parse(line) as unknown;
          if (onlyAuditRecords && (!isRecord(parsed) || parsed["audit"] !== true)) {
            return null;
          }
          return parseAuditEntry(parsed);
        } catch {
          return null;
        }
      })
      .filter((entry): entry is AuditEntry => entry !== null);
  } catch {
    return [];
  }
}

function entryKey(entry: AuditEntry): string {
  return `${entry.ts}\0${entry.actor}\0${entry.action}\0${entry.target}\0${entry.result}`;
}

const bufferOf = (entry: AuditEntry): AuditEntry[] => (ROUTINE.has(entry.action) ? routine : changes);

/** Everything kept, newest first. */
function allEntries(): AuditEntry[] {
  return [...changes, ...routine].sort((a, b) => b.ts.localeCompare(a.ts));
}

function loadFromDisk(): void {
  if (loadedFromDisk) return;
  loadedFromDisk = true;

  const entries = [...readJsonLines(auditLogPath, false), ...readJsonLines(appLogPath, true)];
  const seen = new Set(allEntries().map(entryKey));

  for (const entry of entries) {
    const key = entryKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    bufferOf(entry).push(entry);
  }

  for (const buffer of [changes, routine]) {
    buffer.sort((a, b) => b.ts.localeCompare(a.ts));
    if (buffer.length > CAPACITY) buffer.length = CAPACITY;
  }
}

export function pushAuditEntry(entry: AuditEntry): void {
  loadFromDisk();
  const buffer = bufferOf(entry);
  buffer.unshift(entry);
  if (buffer.length > CAPACITY) buffer.length = CAPACITY;

  try {
    fs.mkdirSync(config.logDir, { recursive: true });
    fs.appendFileSync(auditLogPath, `${JSON.stringify(entry)}\n`, "utf8");
  } catch {
    // Keep audit events available in memory even if the log directory is unavailable.
  }
}

export function getAuditEntries(limit = 100): readonly AuditEntry[] {
  loadFromDisk();
  return allEntries().slice(0, limit);
}

function includesFilter(value: string, filter: string | undefined): boolean {
  if (!filter) return true;
  return value.toLowerCase().includes(filter.toLowerCase());
}

function parseTime(value: string | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

export function queryAuditEntries(query: AuditQuery = {}): AuditResult {
  loadFromDisk();

  const pageSize = Math.min(Math.max(query.pageSize ?? 25, 1), 100);
  const page = Math.max(query.page ?? 1, 1);
  const fromTime = parseTime(query.from);
  const toTime = parseTime(query.to);
  const terms = (query.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = allEntries().filter((entry) => {
    const entryTime = Date.parse(entry.ts);
    return terms.every((term) => [entry.actor, entry.action, entry.target].some((field) => includesFilter(field, term))) &&
      includesFilter(entry.actor, query.actor) &&
      includesFilter(entry.action, query.action) &&
      includesFilter(entry.target, query.target) &&
      (fromTime === null || (Number.isFinite(entryTime) && entryTime >= fromTime)) &&
      (toTime === null || (Number.isFinite(entryTime) && entryTime <= toTime));
  });
  const total = filtered.length;
  const totalPages = Math.max(Math.ceil(total / pageSize), 1);
  const normalizedPage = Math.min(page, totalPages);
  const start = (normalizedPage - 1) * pageSize;

  return {
    entries: filtered.slice(start, start + pageSize),
    total,
    page: normalizedPage,
    pageSize,
    totalPages,
  };
}
