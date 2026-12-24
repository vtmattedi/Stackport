import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Squircle } from "lucide-react";
import type { LogCoverage } from "../../api/types";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { CHART_TOOLTIP_STYLE } from "../../lib/charts";
import styles from "./Traffic.module.scss";

// ── Period ───────────────────────────────────────────────────────────────
export type PeriodId = "24h" | "7d" | "30d";

export const PERIODS: Array<{ value: PeriodId; label: string; days: number; hours: number }> = [
  { value: "24h", label: "24 h", days: 1, hours: 24 },
  { value: "7d", label: "7 d", days: 7, hours: 168 },
  { value: "30d", label: "30 d", days: 30, hours: 720 },
];

export function periodInfo(period: PeriodId) {
  return PERIODS.find((p) => p.value === period) ?? PERIODS[0];
}

// ── Colors ───────────────────────────────────────────────────────────────
export const STATUS_COLORS = { "2xx": "#45c487", "3xx": "#7d80ff", "4xx": "#e9b44c", "5xx": "#ff7a70" } as const;

// ── Formatters ───────────────────────────────────────────────────────────
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatMs(ms: number | null | undefined): string {
  if (ms == null) return "—";
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export function formatPct(value: number, digits = 1): string {
  return `${value.toFixed(digits)}%`;
}

export function formatDay(date: ReactNode): string {
  const d = new Date(String(date));
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
}

export function formatDateTime(ts: ReactNode): string {
  const d = new Date(String(ts));
  if (Number.isNaN(d.getTime())) return String(ts);
  return `${formatDay(ts)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Nginx hour buckets look like "2026-10-24T13:00" (UTC) — show them in local time. */
export function formatHourBucket(ts: ReactNode): string {
  const d = new Date(`${String(ts)}:00Z`);
  if (Number.isNaN(d.getTime())) return String(ts);
  return `${String(d.getHours()).padStart(2, "0")}h`;
}

export function formatClock(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

interface TooltipPayloadItem { name: string; value: number; color: string }

export function SeriesTooltip({ active, payload, label, labelFormatter, valueFormatter }: {
  active?: boolean;
  payload?: TooltipPayloadItem[];
  label?: string;
  labelFormatter?: (label: string) => string;
  valueFormatter?: (value: number) => string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div style={CHART_TOOLTIP_STYLE}>
      {label && <div style={{ color: "#9aa3b8", marginBottom: 4 }}>{labelFormatter ? labelFormatter(label) : label}</div>}
      {payload.map((entry) => (
        <div key={entry.name} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
          <Squircle size={10} fill={entry.color} color="none" strokeWidth={0} style={{ flexShrink: 0 }} />
          <span style={{ color: "#9aa3b8" }}>{entry.name}:</span>
          <span>{valueFormatter ? valueFormatter(entry.value) : entry.value.toLocaleString()}</span>
        </div>
      ))}
    </div>
  );
}

/** The proxy's log cannot be read, so nothing on these pages is known. */
export function TrafficUnavailable({ reason }: { reason?: string | null }) {
  return (
    <Alert variant="destructive"><AlertDescription className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <p><strong>Traffic cannot be read.</strong> Stackport counts requests from the proxy's log, and the log did not open. Your sites are not affected by this.</p>
        {reason && <details><summary className="cursor-pointer">Details</summary><pre className="output-block">{reason}</pre></details>}
      </div>
      <Button asChild size="sm" variant="outline"><Link to="/domains/proxy">Check the proxy</Link></Button>
    </AlertDescription></Alert>
  );
}

/** Slack before a late first entry counts as missing history rather than a quiet hour. */
const COVERAGE_SLACK_MS = 3600_000;

/**
 * Says when the traffic shown doesn't span the whole chosen period: the read was capped
 * (only the newest requests), the view was cleared, or the log starts later (Docker keeps
 * a few rotated files, and history restarts when the nginx container is recreated).
 */
export function CoverageNote({ coverage, hours, periodLabel }: { coverage: LogCoverage | undefined; hours: number; periodLabel: string }) {
  if (!coverage) return null;
  const periodStart = Date.now() - hours * 3600_000;
  const from = coverage.oldestAt ? formatDateTime(coverage.oldestAt) : null;
  if (coverage.capped) {
    return (
      <p className={styles.note}>
        Only the newest requests are counted{from ? `, back to ${from}` : ""}. There were too many in {periodLabel} to read them all.
      </p>
    );
  }
  if (coverage.clearedAt) {
    return <p className={styles.note}>Counting from {formatDateTime(coverage.clearedAt)}, when this view was cleared.</p>;
  }
  if (coverage.oldestAt && Date.parse(coverage.oldestAt) > periodStart + COVERAGE_SLACK_MS) {
    return (
      <p className={styles.note}>
        Counted from {from}: the proxy's log does not go further back.
      </p>
    );
  }
  return null;
}
