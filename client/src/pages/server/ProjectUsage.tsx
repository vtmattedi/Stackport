import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { ProjectResourceSummaryItem } from "../../api/types";
import { ProjectResourceCharts } from "../../components/ProjectResourceCharts";
import { TimeAgo } from "../../components/TimeAgo";
import { Segmented } from "../../components/ui/segmented";
import { formatMemory, formatPercentTick } from "../../lib/charts";
import { sampleIsStale } from "../../lib/homeStatus";
import card from "../overview/Overview.module.scss";
import styles from "../traffic/Traffic.module.scss";
import { HEALTH_PERIODS, type HealthPeriod } from "./HostHealth";

type Metric = "cpu" | "memory" | "disk" | "network";
const METRICS: readonly { value: Metric; label: string; color: string; of: (item: ProjectResourceSummaryItem) => number | null; format: (value: number) => string }[] = [
  { value: "cpu", label: "CPU", color: "#7d80ff", of: (item) => item.cpuPercent, format: formatPercentTick },
  { value: "memory", label: "Memory", color: "#5fb7e8", of: (item) => item.memUsedMb, format: formatMemory },
  { value: "disk", label: "Disk", color: "#c28cf0", of: (item) => item.diskSizeMb, format: formatMemory },
  { value: "network", label: "Network", color: "#4fbfb3", of: (item) => item.netRxMb === null || item.netTxMb === null ? null : item.netRxMb + item.netTxMb, format: formatMemory },
];
const HOURS: Record<HealthPeriod, number> = { "24h": 24, "7d": 168 };

/** Projects ranked by what they use, on average, each opening into its own history. */
export function ProjectUsage() {
  const [metric, setMetric] = useState<Metric>("cpu");
  const [period, setPeriod] = useState<HealthPeriod>("24h");
  const [open, setOpen] = useState<number | null>(null);
  const hours = HOURS[period];
  const summary = useQuery({ queryKey: ["resources", hours], queryFn: () => api.getProjectResourcesSummary(hours), staleTime: 60_000, refetchInterval: 60_000 });
  const plot = METRICS.find(({ value }) => value === metric) ?? METRICS[0]!;
  const rows = (summary.data?.projects ?? []).map((item) => ({ item, value: plot.of(item) })).sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  const top = Math.max(0, ...rows.map(({ value }) => value ?? 0));

  return (
    <section id="usage" className={card.card} aria-labelledby="usage-heading">
      <header className="flex-wrap"><h2 id="usage-heading">Who is using it</h2>
        <div className={styles.chips}><Segmented label="Resource" value={metric} options={METRICS} onChange={setMetric} /><Segmented label="Period" value={period} options={HEALTH_PERIODS} onChange={setPeriod} /></div></header>
      {summary.error && !summary.data ? <p className={styles.empty} role="alert">{summary.error.message}</p>
        : rows.length === 0 ? <p className={styles.empty}>{summary.isLoading ? "Loading…" : "No project has been measured yet."}</p>
        : <ul className={styles.ranked}>{rows.map(({ item, value }) => (
          <li key={item.projectId}>
            <button type="button" className={`${styles.rank} ${styles.usage}`} aria-expanded={open === item.projectId} onClick={() => setOpen(open === item.projectId ? null : item.projectId)}>
              <span className={styles.name}>{item.name}{item.sampledAt && sampleIsStale(item.sampledAt, Date.now()) && <small>Last measured <TimeAgo ts={item.sampledAt} /></small>}</span>
              <span className={styles.track}><i className={styles.bar} style={{ "--c": plot.color, width: `${top > 0 ? ((value ?? 0) / top) * 100 : 0}%` } as React.CSSProperties} /></span>
              <span className={styles.figure}>{value === null ? "—" : plot.format(value)}</span>
              <ChevronDown size={16} />
            </button>
            {open === item.projectId && <History id={item.projectId} hours={hours} />}
          </li>
        ))}</ul>}
    </section>
  );
}

function History({ id, hours }: { id: number; hours: number }) {
  const query = useQuery({ queryKey: ["resources", id, hours], queryFn: () => api.getProjectResources(id, hours), staleTime: 60_000 });
  return (
    <div className={styles.charts}>
      {query.isLoading ? <p className={styles.note}>Loading…</p> : query.error ? <p className={styles.note} role="alert">{query.error.message}</p> : <ProjectResourceCharts resources={query.data ?? null} chartHeight={160} />}
      <Link className="ext-link text-sm" to={`/instances/${id}`}>Open the project</Link>
    </div>
  );
}
