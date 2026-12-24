import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { HardwareData } from "../../api/types";
import { useChannelData } from "../../context/SocketContext";
import { formatBytes, formatRate, formatUptime } from "../../lib/format";
import { cn } from "../../lib/utils";
import styles from "./HostPanel.module.scss";

function level(pct: number | null): string | undefined {
  if (pct === null) return undefined;
  return pct >= 90 ? styles.critical : pct >= 75 ? styles.warning : undefined;
}

/** A ring filled to `pct`, with the value inside. */
function RingGauge({ label, pct, sub }: { label: string; pct: number | null; sub?: string }) {
  const r = 26;
  const circumference = 2 * Math.PI * r;
  const filled = pct === null ? 0 : Math.max(0, Math.min(100, pct)) / 100 * circumference;
  return (
    <div className={styles.gauge}>
      <svg viewBox="0 0 64 64" width={64} height={64} aria-hidden>
        <circle cx={32} cy={32} r={r} className={styles.gaugeTrack} />
        <circle
          cx={32} cy={32} r={r}
          className={cn(styles.gaugeFill, level(pct))}
          strokeDasharray={`${filled} ${circumference}`}
          transform="rotate(-90 32 32)"
        />
        <text x={32} y={36} textAnchor="middle" className={styles.gaugeValue}>{pct === null ? "—" : `${Math.round(pct)}%`}</text>
      </svg>
      <span className={styles.gaugeLabel}>{label}</span>
      {sub && <span className={styles.gaugeSub}>{sub}</span>}
    </div>
  );
}

/** CPU and memory over the last hour (the last twelve 5-minute buckets). */
function Sparkline({ data }: { data: HardwareData["history"] }) {
  const points = data.slice(-12);
  if (points.length < 2) return null;
  const line = (pick: (p: (typeof points)[number]) => number) => points
    .map((p, i) => `${(i / (points.length - 1)) * 200},${40 - (Math.max(0, Math.min(100, pick(p))) / 100) * 40}`)
    .join(" ");
  return (
    <div className={styles.spark}>
      <svg viewBox="0 0 200 40" preserveAspectRatio="none" width="100%" height={40} aria-hidden>
        <polyline points={line((p) => p.memAvg)} className={styles.sparkMem} />
        <polyline points={line((p) => p.cpuAvg)} className={styles.sparkCpu} />
      </svg>
      <span className={styles.sparkLegend}><i className={styles.sparkCpuKey} />CPU <i className={styles.sparkMemKey} />Memory · last hour</span>
    </div>
  );
}

function useHardware(): HardwareData | null {
  return useChannelData<HardwareData>("hardware", { fallback: () => api.getHardware(24) }).data;
}

/** What the machine is doing now: gauges, then the numbers behind them. */
export function HostPanel({ onNavigate }: { onNavigate?: () => void }) {
  const data = useHardware();
  const latest = data?.latest ?? null;
  const disk = data?.disk ?? null;
  const diskPct = disk && disk.totalBytes > 0 ? 100 * (1 - disk.freeBytes / disk.totalBytes) : null;
  return (
    <div className={styles.hostPanel}>
      <div className={styles.gauges}>
        <RingGauge label="CPU" pct={latest?.cpuPercent ?? null} sub={data ? `${data.cpuCount} cores` : undefined} />
        <RingGauge label="Memory" pct={latest?.memPercent ?? null} sub={latest ? `${formatBytes(latest.memUsedMb * 1048576)} used` : undefined} />
        <RingGauge label="Disk" pct={diskPct} sub={disk ? `${formatBytes(disk.freeBytes)} free` : "n/a"} />
      </div>
      <dl className={styles.facts}>
        <dt>Load (1m)</dt><dd>{latest ? latest.load1.toFixed(2) : "—"}</dd>
        <dt>Network</dt>
        <dd>{latest?.netRxBps != null && latest.netTxBps != null ? `↓ ${formatRate(latest.netRxBps)}  ↑ ${formatRate(latest.netTxBps)}` : "n/a"}</dd>
        <dt>Uptime</dt><dd>{data ? formatUptime(data.uptimeS) : "—"}</dd>
        <dt>Host</dt><dd className="mono">{data?.hostname ?? "—"}</dd>
      </dl>
      {data && <Sparkline data={data.history} />}
      <Link to="/server/health" className={styles.more} onClick={onNavigate}>Open server health</Link>
    </div>
  );
}
