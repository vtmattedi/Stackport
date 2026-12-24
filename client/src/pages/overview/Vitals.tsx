import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { HardwareData, HardwareHistoryPoint } from "../../api/types";
import { Sparkline } from "../../components/Sparkline";
import { useChannelData } from "../../context/SocketContext";
import { formatBytes, formatRate } from "../../lib/format";
import styles from "./Overview.module.scss";

const series = (history: HardwareHistoryPoint[], pick: (point: HardwareHistoryPoint) => number | null) => history.map(pick);
const MB = 1024 * 1024;

/** The machine in four figures, each with the shape of its last day. */
export function Vitals() {
  const { data } = useChannelData<HardwareData>("hardware", { fallback: () => api.getHardware(24) });
  const latest = data?.latest ?? null;
  const disk = data?.disk ?? null;
  const history = data?.history ?? [];
  const network = latest && latest.netRxBps !== null && latest.netTxBps !== null ? latest.netRxBps + latest.netTxBps : null;
  const figures = [
    { label: "CPU", value: latest && `${Math.round(latest.cpuPercent)}%`, note: data ? `CPU, ${data.cpuCount} cores` : "CPU", color: "#7d80ff", max: 100, high: (latest?.cpuPercent ?? 0) >= 90, values: series(history, (point) => point.cpuAvg) },
    { label: "Memory", value: latest && formatBytes(latest.memUsedMb * MB), note: latest ? `Memory, of ${formatBytes(latest.memTotalMb * MB)}` : "Memory", color: "#5fb7e8", max: 100, high: (latest?.memPercent ?? 0) >= 90, values: series(history, (point) => point.memAvg) },
    { label: "Disk", value: disk && formatBytes(disk.totalBytes - disk.freeBytes), note: disk ? `Disk, of ${formatBytes(disk.totalBytes)}` : "Disk", color: "#c28cf0", max: 100, high: !!disk && disk.freeBytes / disk.totalBytes < 0.1, values: series(history, (point) => point.diskUsedPct) },
    { label: "Network", value: network === null ? null : formatRate(network), note: "Network, in and out", color: "#4fbfb3", max: undefined, high: false, values: series(history, (point) => point.netRxBps === null || point.netTxBps === null ? null : point.netRxBps + point.netTxBps) },
  ];
  return (
    <section className={styles.vitals} aria-label="Server now, and over the last 24 hours">
      {figures.map(({ label, value, note, color, max, high, values }) => (
        <Link key={label} to="/server/health" className={styles.vital} data-high={high || undefined}>
          <strong>{value ?? "—"}</strong>
          <span>{value ? note : `${label} not measured`}</span>
          <Sparkline values={values} color={color} max={max} className={styles.vitalLine} />
        </Link>
      ))}
    </section>
  );
}
