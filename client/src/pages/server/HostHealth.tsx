import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import type { HardwareData, HardwareHistoryPoint } from "../../api/types";
import { ResourceHistoryChart, type ResourceSeries } from "../../components/ResourceHistoryChart";
import { Sparkline } from "../../components/Sparkline";
import { TimeAgo } from "../../components/TimeAgo";
import { Segmented } from "../../components/ui/segmented";
import { useChannelData } from "../../context/SocketContext";
import { formatMemory, formatPercentTick } from "../../lib/charts";
import { formatBytes, formatRate, formatUptime } from "../../lib/format";
import { sampleIsStale } from "../../lib/homeStatus";
import card from "../overview/Overview.module.scss";
import styles from "./Health.module.scss";
import { HostingerTraffic } from "./HostingerTraffic";

type Metric = "cpu" | "memory" | "disk" | "network";
const METRICS: Record<Metric, { title: string; series: ResourceSeries<HardwareHistoryPoint>[]; format: (value: number) => string; domain?: [number, number] }> = {
  cpu: { title: "CPU used", format: formatPercentTick, domain: [0, 100], series: [{ key: "cpuAvg", label: "Average", color: "#7d80ff" }, { key: "cpuMax", label: "Peak", color: "#b9bbff" }] },
  memory: { title: "Memory used", format: formatPercentTick, domain: [0, 100], series: [{ key: "memAvg", label: "Average", color: "#5fb7e8" }, { key: "memMax", label: "Peak", color: "#b5dcf3" }] },
  disk: { title: "Disk used", format: formatPercentTick, domain: [0, 100], series: [{ key: "diskUsedPct", label: "Used", color: "#c28cf0" }] },
  network: { title: "Network", format: formatRate, series: [{ key: "netRxBps", label: "In", color: "#4fbfb3" }, { key: "netTxBps", label: "Out", color: "#a6e0d9" }] },
};
export type HealthPeriod = "24h" | "7d";
export const HEALTH_PERIODS = [{ value: "24h", label: "24 h" }, { value: "7d", label: "7 d" }] as const;

/** Four figures; the one that is picked is drawn below over time. */
export function HostHealth() {
  const [params] = useSearchParams();
  const { data, connected, refresh, error } = useChannelData<HardwareData>("hardware", { fallback: () => api.getHardware(24) });
  const [metric, setMetric] = useState<Metric>("cpu");
  const [period, setPeriod] = useState<HealthPeriod>("24h");
  const week = useQuery({ queryKey: ["hardware", 168], queryFn: () => api.getHardware(168), enabled: period === "7d", staleTime: 60_000 });
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const clock = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(clock);
  }, []);
  useEffect(() => {
    if (connected) return;
    const poll = window.setInterval(refresh, 30_000);
    return () => window.clearInterval(poll);
  }, [connected, refresh]);

  const latest = data?.latest ?? null;
  const disk = data?.disk ?? null;
  const history = data?.history ?? [];
  const plotted = period === "7d" ? week.data?.history ?? [] : history;
  const used = disk && disk.totalBytes > 0 ? 100 * (1 - disk.freeBytes / disk.totalBytes) : null;
  const measured = latest && (latest.netRxBps !== null || latest.netTxBps !== null);
  const stale = latest && sampleIsStale(latest.sampledAt, now);
  const figures: { key: Metric; value: string | null; note: string; color: string; max?: number; high?: boolean; values: (number | null)[] }[] = [
    { key: "cpu", value: latest && formatPercentTick(latest.cpuPercent), note: data ? `CPU, ${data.cpuCount} cores` : "CPU", color: "#7d80ff", max: 100, high: (latest?.cpuPercent ?? 0) >= 90, values: history.map((point) => point.cpuAvg) },
    { key: "memory", value: latest && formatPercentTick(latest.memPercent), note: latest ? `Memory, ${formatMemory(latest.memUsedMb)} of ${formatMemory(latest.memTotalMb)}` : "Memory", color: "#5fb7e8", max: 100, high: (latest?.memPercent ?? 0) >= 90, values: history.map((point) => point.memAvg) },
    { key: "disk", value: used === null ? null : formatPercentTick(used), note: disk ? `Disk, ${formatBytes(disk.freeBytes)} free` : "Disk not measured", color: "#c28cf0", max: 100, high: (used ?? 0) >= 90, values: history.map((point) => point.diskUsedPct) },
    { key: "network", value: measured ? formatRate((latest.netRxBps ?? 0) + (latest.netTxBps ?? 0)) : null, note: measured ? `In ${formatRate(latest.netRxBps ?? 0)}, out ${formatRate(latest.netTxBps ?? 0)}` : "Network not measured", color: "#4fbfb3", values: history.map((point) => point.netRxBps === null || point.netTxBps === null ? null : point.netRxBps + point.netTxBps) },
  ];
  const linkedTraffic = params.get("view") === "vps-traffic";

  return (
    <>
      <p className={styles.facts} role="status" data-stale={stale || (error && !!latest) || undefined}>
        {data && <><b>{data.hostname}</b><span>Up {formatUptime(data.uptimeS)}</span></>}
        {latest ? <><span>Load {latest.load1.toFixed(2)}</span><span>{stale || error ? "Not updating, last measured" : "Measured"} <TimeAgo ts={latest.sampledAt} /></span></>
          : <span>{error ? "The server could not be measured." : data ? "Nothing measured yet." : "Loading…"}</span>}
      </p>
      {linkedTraffic && <HostingerTraffic linked />}
      <div className={card.vitals} style={{ margin: 0 }} role="group" aria-label="Pick what to draw">
        {figures.map(({ key, value, note, color, max, high, values }) => (
          <button key={key} type="button" className={`${card.vital} ${styles.pick}`} aria-pressed={metric === key} style={{ "--c": color } as React.CSSProperties} data-high={high || undefined} onClick={() => setMetric(key)}>
            <strong>{value ?? "—"}</strong><span>{note}</span>
            <Sparkline values={values} color={color} max={max} className={card.vitalLine} />
          </button>
        ))}
      </div>
      <section className={`${card.card} ${styles.history}`} aria-label="History">
        <Segmented label="Period" value={period} options={HEALTH_PERIODS} onChange={setPeriod} />
        <ResourceHistoryChart {...METRICS[metric]} history={plotted} height={232}
          emptyText={(period === "7d" ? week.isLoading : !data && !error) ? "Loading…" : metric === "disk" || metric === "network" ? "Not measured. Stackport needs the server's /proc and data folder mounted for this." : "Nothing measured in this period."} />
      </section>
      {!linkedTraffic && <HostingerTraffic />}
    </>
  );
}
