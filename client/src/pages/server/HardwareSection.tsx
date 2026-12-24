import { useEffect, useState } from "react";
import { Loader, RefreshCw } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import type { HardwareData, HardwareHistoryPoint } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { ResourceHistoryChart, type ResourceSeries } from "../../components/ResourceHistoryChart";
import { SubShellSectionHeader } from "../../components/SubShell";
import { TimeAgo } from "../../components/TimeAgo";
import { Button } from "../../components/ui/button";
import { Hint } from "../../components/ui/text";
import { useChannelData } from "../../context/SocketContext";
import { formatMemory, formatPercentTick } from "../../lib/charts";
import { formatBytes, formatRate, formatUptime } from "../../lib/format";
import { sampleIsStale } from "../../lib/homeStatus";
import styles from "./Hardware.module.scss";
import { HostingerTraffic } from "./HostingerTraffic";

type Metric = "cpu" | "memory" | "disk" | "network";

const METRICS: Record<Metric, {
  label: string;
  title: string;
  series: ResourceSeries<HardwareHistoryPoint>[];
  format: (value: number) => string;
  domain?: [number, number];
}> = {
  cpu: {
    label: "CPU", title: "CPU usage", format: formatPercentTick, domain: [0, 100],
    series: [{ key: "cpuAvg", label: "Average", color: "#7d80ff" }, { key: "cpuMax", label: "Peak", color: "#b9bbff" }],
  },
  memory: {
    label: "Memory", title: "Host memory used", format: formatPercentTick, domain: [0, 100],
    series: [{ key: "memAvg", label: "Average", color: "#5fb7e8" }, { key: "memMax", label: "Peak", color: "#b5dcf3" }],
  },
  disk: {
    label: "Disk", title: "Disk space used", format: formatPercentTick, domain: [0, 100],
    series: [{ key: "diskUsedPct", label: "Used", color: "#c28cf0" }],
  },
  network: {
    label: "Network", title: "Network throughput", format: formatRate,
    series: [{ key: "netRxBps", label: "Received", color: "#4fbfb3" }, { key: "netTxBps", label: "Sent", color: "#a6e0d9" }],
  },
};

const METRIC_OPTIONS = Object.entries(METRICS).map(([value, { label }]) => ({ value, label }));
const MOUNT_HINT = "Host data mount unavailable";

export function HardwareSection() {
  const [params] = useSearchParams();
  const showTrafficFirst = params.get("view") === "vps-traffic";
  const { data, connected, refresh, loading, fetching, error } = useChannelData<HardwareData>("hardware", {
    fallback: () => api.getHardware(24),
  });
  const [metric, setMetric] = useState<Metric>("cpu");
  const [now, setNow] = useState(Date.now);
  const plot = METRICS[metric];
  const latest = data?.latest;
  const disk = data?.disk;
  const diskPct = disk && disk.totalBytes > 0 ? 100 * (1 - disk.freeBytes / disk.totalBytes) : null;
  const stale = latest && sampleIsStale(latest.sampledAt, now);
  const rx = latest?.netRxBps;
  const tx = latest?.netTxBps;

  useEffect(() => {
    const clock = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(clock);
  }, []);

  useEffect(() => {
    if (connected) return;
    const poll = window.setInterval(refresh, 30_000);
    return () => window.clearInterval(poll);
  }, [connected, refresh]);

  return (
    <>
      <SubShellSectionHeader title="Health"
        description={data ? <>{data.hostname} · {data.cpuCount} cores · up {formatUptime(data.uptimeS)}</> : undefined}
        actions={<Button type="button" variant="outline" size="sm" onClick={refresh} disabled={fetching}>
          {fetching ? <Loader size={13} className="spin" /> : <RefreshCw size={13} />} Refresh
        </Button>} />

      {showTrafficFirst && <HostingerTraffic linked />}
      <div className={styles.sampleStatus} role="status">
        {latest ? (
          <>
            <span>{stale ? "Stale sample" : connected ? "Live" : "Polling"} · <TimeAgo ts={latest.sampledAt} /></span>
            <span>1-min load {latest.load1.toFixed(2)}</span>
          </>
        ) : <span>{loading ? "Loading hardware samples…" : error ? "Could not load hardware samples." : "No hardware samples yet."}</span>}
        {latest && error && <span>Refresh failed. Showing the last sample.</span>}
      </div>
      <dl className={styles.statGrid} aria-label="Current hardware usage">
        <div className={styles.statCard}>
          <dt>CPU used</dt>
          <dd className={styles.statValue}>{latest ? formatPercentTick(latest.cpuPercent) : "—"}</dd>
        </div>
        <div className={styles.statCard}>
          <dt>Memory used</dt>
          <dd className={styles.statValue}>{latest ? formatMemory(latest.memUsedMb) : "—"}</dd>
          {latest && <dd className={styles.statSub}>{formatPercentTick(latest.memPercent)} of {formatMemory(latest.memTotalMb)}</dd>}
        </div>
        <div className={styles.statCard}>
          <dt>Disk used</dt>
          <dd className={styles.statValue}>{diskPct === null ? "—" : formatPercentTick(diskPct)}</dd>
          {disk ? <dd className={styles.statSub}>{formatBytes(disk.freeBytes)} free of {formatBytes(disk.totalBytes)}</dd>
            : data && <dd className={styles.statSub}>{MOUNT_HINT}</dd>}
        </div>
        <div className={styles.statCard}>
          <dt>Network</dt>
          {rx == null && tx == null ? <>
            <dd className={styles.statValue}>—</dd>
            {latest && <dd className={styles.statSub}>{MOUNT_HINT}</dd>}
          </> : <dd className={styles.statRates}>
            <span>In <strong>{rx == null ? "—" : formatRate(rx)}</strong></span>
            <span>Out <strong>{tx == null ? "—" : formatRate(tx)}</strong></span>
          </dd>}
        </div>
      </dl>

      <section className="card" aria-labelledby="hardware-history">
        <div className={styles.historyHead}>
          <div>
            <h3 id="hardware-history" className="card-title">History</h3>
            <Hint>5-minute samples over the last 24 hours</Hint>
          </div>
          <label className={styles.metricSelect} htmlFor="hardware-metric">
            <span className="sr-only">History metric</span>
            <AppSelect id="hardware-metric" value={metric} onValueChange={(value) => setMetric(value as Metric)} options={METRIC_OPTIONS} />
          </label>
        </div>
        {loading && !data ? <Hint>Loading history…</Hint> :
          error && !data ? <Hint>History unavailable. Refresh to try again.</Hint> :
          <ResourceHistoryChart {...plot} history={data?.history ?? []} height={228}
            emptyText={metric === "network" || metric === "disk" ? "No samples for this metric in the last 24 hours." : "No history samples yet."} />}
      </section>
      {!showTrafficFirst && <HostingerTraffic />}
    </>
  );
}
