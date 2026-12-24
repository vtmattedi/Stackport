import type { ProjectResourceData, ProjectResourceHistoryPoint } from "../api/types";
import { formatMemory, formatPercentTick } from "../lib/charts";
import { ResourceHistoryChart, type ResourceSeries } from "./ResourceHistoryChart";
import styles from "./ProjectResourceCharts.module.scss";

const CPU: ResourceSeries<ProjectResourceHistoryPoint>[] = [
  { key: "cpuAvg", label: "Average", color: "#7d80ff" },
  { key: "cpuMax", label: "Peak", color: "#b9bbff" },
];
const MEMORY: ResourceSeries<ProjectResourceHistoryPoint>[] = [
  { key: "memUsedMb", label: "Average used", color: "#5fb7e8" },
  { key: "memUsedMaxMb", label: "Peak used", color: "#b5dcf3" },
];
const NETWORK: ResourceSeries<ProjectResourceHistoryPoint>[] = [
  { key: "netRxMb", label: "Received", color: "#4fbfb3" },
  { key: "netTxMb", label: "Sent", color: "#a6e0d9" },
];
const DISK: ResourceSeries<{ ts: string; sizeMb: number }>[] = [
  { key: "sizeMb", label: "Project folder", color: "#c28cf0" },
];

export function ProjectResourceCharts({ resources, chartHeight = 180 }: {
  resources: ProjectResourceData | null; chartHeight?: number;
}) {
  const history = resources?.history ?? [];
  const diskHistory = (resources?.diskSize.history ?? []).map((point) => ({
    ts: point.ts,
    sizeMb: point.sizeBytes / (1024 * 1024),
  }));

  return (
    <div className={styles.chartsGrid}>
      <ResourceHistoryChart title="CPU usage" history={history} series={CPU} format={formatPercentTick}
        emptyText="No CPU history yet." height={chartHeight} />
      <ResourceHistoryChart title="Memory used" history={history} series={MEMORY} format={formatMemory}
        emptyText="No memory history yet." height={chartHeight} />
      <ResourceHistoryChart title="Network volume per 5 minutes" history={history} series={NETWORK} format={formatMemory}
        emptyText="No network history yet." height={chartHeight} />
      <ResourceHistoryChart title="Project folder size" history={diskHistory} series={DISK} format={formatMemory}
        emptyText="No folder size history yet." height={chartHeight} />
    </div>
  );
}
