import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ChevronUp, Cpu, Layers, List, Server, XCircle } from "lucide-react";
import { AreaChart, Area, LineChart, Line, CartesianGrid, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer } from "recharts";
import type { ProjectResourceSummaryItem, ResourceMetric } from "../../api/types";
import { busiestSeries } from "../../lib/busiestSeries";
import { CHART_GRID_COLOR, CHART_TICK, RESOURCE_CHART_MARGIN, formatChartTick, formatMemory, formatPercentTick } from "../../lib/charts";
import { cn } from "../../lib/utils";
import { AppSelect } from "../../components/AppSelect";
import { ProjectResourceCharts } from "../../components/ProjectResourceCharts";
import { sampleIsStale } from "../../lib/homeStatus";
import { TimeAgo } from "../../components/TimeAgo";
import { useInsights, useScope } from "./InsightsContext";
import { useHardware, useProjectResources, useResourceHours, useResourceSummary, useResourceTimeseries } from "./data";
import {
  ChartState, formatDateTime, formatDay, formatPct, Notice, Panel, RESOURCE_RETENTION_HOURS, SERIES_COLORS, SeriesLegend, SeriesTooltip,
} from "./shared";
import styles from "./Insights.module.scss";

const METRIC_OPTIONS: Array<{ value: ResourceMetric; label: string }> = [
  { value: "cpu", label: "CPU" },
  { value: "mem", label: "Memory" },
  { value: "net", label: "Network" },
  { value: "disk", label: "Disk" },
];

/** Lines in the usage chart. The table below it lists every project. */
const CHARTED_PROJECTS = 5;

type SortColumn = "cpu" | "memory" | "net" | "disk";

function sortValue(p: ProjectResourceSummaryItem, column: SortColumn): number {
  switch (column) {
    case "cpu": return p.cpuPercent ?? -1;
    case "memory": return p.memUsedMb ?? -1;
    case "net": return p.netRxMb === null || p.netTxMb === null ? -1 : p.netRxMb + p.netTxMb;
    case "disk": return p.diskSizeMb ?? -1;
  }
}

function SortHeader({ label, column, sort, onSort, className }: {
  label: string; column: SortColumn; sort: { column: SortColumn; dir: "asc" | "desc" } | null; onSort: (c: SortColumn) => void; className?: string;
}) {
  const active = sort?.column === column;
  return (
    <th className={className} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
      <button type="button" className={styles.sortable} aria-label={`Sort by ${label}`} onClick={() => onSort(column)}>
        {label}
        {active && (sort.dir === "asc" ? <ChevronUp size={11} /> : <ChevronDown size={11} />)}
      </button>
    </th>
  );
}

export default function ResourcesSection() {
  const { hours } = useInsights();
  const resourceHours = useResourceHours();
  const windowLabel = resourceHours >= 168 ? "7 d" : `${resourceHours} h`;
  const { isScoped, projectIds } = useScope();

  const hardware = useHardware();
  const summary = useResourceSummary();
  const [metric, setMetric] = useState<ResourceMetric>("cpu");
  const timeseries = useResourceTimeseries(metric);
  const [selected, setSelected] = useState<number | null>(null);
  const activeProject = selected !== null && (!isScoped || projectIds.includes(selected)) ? selected : null;
  const detail = useProjectResources(activeProject);
  const [sort, setSort] = useState<{ column: SortColumn; dir: "asc" | "desc" } | null>({ column: "cpu", dir: "desc" });

  const hostHistory = hardware.data?.history ?? [];
  const hostTick = resourceHours > 24 ? formatDay : formatChartTick;

  const rows = useMemo(() => {
    let list = summary.data?.projects ?? [];
    if (isScoped) list = list.filter((p) => projectIds.includes(p.projectId));
    if (!sort) return list;
    const sorted = [...list].sort((a, b) => sortValue(a, sort.column) - sortValue(b, sort.column));
    return sort.dir === "desc" ? sorted.reverse() : sorted;
  }, [summary.data, isScoped, projectIds, sort]);

  const allSeries = timeseries.data?.series ?? [];
  const series = useMemo(() => busiestSeries(timeseries.data?.series ?? [], CHARTED_PROJECTS), [timeseries.data]);
  const chartRows = useMemo(() => {
    const ts = timeseries.data;
    if (!ts) return [];
    return ts.buckets.map((bucket, i) => {
      const row: Record<string, number | string | null> = { ts: bucket };
      for (const s of ts.series) row[`p${s.projectId}`] = s.values[i] ?? null;
      return row;
    });
  }, [timeseries.data]);
  const seriesTick = timeseries.data?.granularity === "day" ? formatDay : formatChartTick;
  const formatValue = metric === "cpu" ? formatPercentTick : formatMemory;

  function onSort(column: SortColumn) {
    setSort((cur) => (cur?.column === column ? { column, dir: cur.dir === "asc" ? "desc" : "asc" } : { column, dir: "desc" }));
  }

  return (
    <>
      {hours > RESOURCE_RETENTION_HOURS && (
        <Notice>Container and host samples are kept for 7 days, so this section shows the last 7 days.</Notice>
      )}
      {(hardware.error || summary.error || timeseries.error) && <Notice tone="bad">Some resource history could not be loaded.</Notice>}
      {chartRows.some((row) => series.some((item) => row[`p${item.projectId}`] === null)) && <Notice>Gaps indicate periods with missing project samples.</Notice>}

      <Panel
        title="Server"
        icon={Server}
        meta={`${hardware.data?.hostname ?? ""}${hardware.data ? ` · ${hardware.data.cpuCount} vCPU · ` : ""}last ${windowLabel}`}
      >
        <ChartState loading={hardware.loading} empty={hostHistory.length === 0} emptyText="No host samples yet.">
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={hostHistory} margin={RESOURCE_CHART_MARGIN}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_COLOR} vertical={false} />
              <XAxis dataKey="ts" tick={CHART_TICK} tickFormatter={hostTick} minTickGap={40} />
              <YAxis width="auto" tick={CHART_TICK} domain={[0, 100]} tickFormatter={formatPercentTick} />
              <Tooltip cursor={{ stroke: CHART_GRID_COLOR }} content={<SeriesTooltip labelFormatter={formatDateTime} valueFormatter={(v) => formatPct(v)} />} />
              <Line type="monotone" dataKey="cpuAvg" name="CPU" stroke={SERIES_COLORS[0]} strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="memAvg" name="Memory" stroke={SERIES_COLORS[1]} strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="cpuMax" name="CPU peak" stroke={SERIES_COLORS[0]} strokeWidth={1} strokeDasharray="3 3" dot={false} />
              <Legend content={<SeriesLegend />} />
            </LineChart>
          </ResponsiveContainer>
        </ChartState>
      </Panel>

      <Panel
        title="Usage by project"
        icon={Layers}
        meta={`last ${windowLabel}${timeseries.data?.granularity === "day" ? " · daily" : ""}${allSeries.length > series.length ? ` · busiest ${series.length} of ${allSeries.length}` : ""}`}
        actions={<AppSelect value={metric} onValueChange={(v) => setMetric(v as ResourceMetric)} options={METRIC_OPTIONS} triggerClassName={styles.metricSelect} size="sm" />}
      >
        <ChartState loading={timeseries.loading} empty={!series.some((item) => item.values.some((value) => value !== null))} emptyText="No samples for this metric in the selected projects and period." height={260}>
          <ResponsiveContainer width="100%" height={260}>
            <AreaChart data={chartRows} margin={RESOURCE_CHART_MARGIN}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_COLOR} vertical={false} />
              <XAxis dataKey="ts" tick={CHART_TICK} tickFormatter={seriesTick} minTickGap={40} />
              <YAxis width="auto" tick={CHART_TICK} tickFormatter={formatValue} />
              <Tooltip cursor={{ stroke: CHART_GRID_COLOR }} content={<SeriesTooltip labelFormatter={seriesTick} valueFormatter={formatValue} />} />
              {series.map((s, i) => (
                <Area
                  key={s.projectId}
                  dataKey={`p${s.projectId}`}
                  name={s.name}
                  type="monotone"
                  stroke={SERIES_COLORS[i % SERIES_COLORS.length]}
                  fill={SERIES_COLORS[i % SERIES_COLORS.length]}
                  fillOpacity={0.12}
                />
              ))}
              <Legend content={<SeriesLegend />} />
            </AreaChart>
          </ResponsiveContainer>
        </ChartState>
      </Panel>

      <Panel title="Projects" icon={List} meta={`averages over the last ${windowLabel} · click a row for detail`} flush>
        {summary.loading ? (
          <ChartState loading empty={false} emptyText="" height={120}>{null}</ChartState>
        ) : rows.length === 0 ? (
          <div className={styles.emptyText}>No container samples for these projects yet.</div>
        ) : (
          <div className="table-wrap">
            <table className={styles.dataTable}>
              <thead>
                <tr>
                  <th>Project</th>
                  <SortHeader label="CPU" column="cpu" sort={sort} onSort={onSort} className={styles.num} />
                  <SortHeader label="Memory" column="memory" sort={sort} onSort={onSort} className={styles.num} />
                  <SortHeader label="Network" column="net" sort={sort} onSort={onSort} className={cn(styles.num, styles.hideNarrow)} />
                  <SortHeader label="Disk" column="disk" sort={sort} onSort={onSort} className={cn(styles.num, styles.hideNarrow)} />
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const open = activeProject === p.projectId;
                  const stale = p.sampledAt && sampleIsStale(p.sampledAt, Date.now());
                  const network = p.netRxMb === null || p.netTxMb === null ? null : p.netRxMb + p.netTxMb;
                  return (
                    <tr key={p.projectId} className={cn(open && styles.clickRowActive)}>
                      <td>
                        <button type="button" className={styles.hostRow} aria-expanded={open} onClick={() => setSelected(open ? null : p.projectId)}>
                          <ChevronRight size={13} className={cn(styles.chevron, open && styles.chevronOpen)} />
                          <span className="wrap-anywhere">{p.name}</span>
                        </button>
                        {p.sampledAt ? <div className={styles.dim}>{stale ? "Last sample " : "Sampled "}<TimeAgo ts={p.sampledAt} /></div> : <div className={styles.dim}>No container samples</div>}
                      </td>
                      <td className={cn("mono", styles.num)}>
                        {p.cpuPercent === null ? "—" : <><span className={styles.meter}><span style={{ width: `${Math.min(100, p.cpuPercent)}%` }} /></span>{formatPct(p.cpuPercent)}</>}
                      </td>
                      <td className={cn("mono", styles.num)}>
                        {p.memUsedMb === null ? "—" : formatMemory(p.memUsedMb)}
                        {p.memHostPercent != null && <span className={styles.dim}> · {formatPct(p.memHostPercent, 0)} of Docker host</span>}
                      </td>
                      <td className={cn("mono", styles.num, styles.dim, styles.hideNarrow)}>{network === null ? "—" : formatMemory(network)}</td>
                      <td className={cn("mono", styles.num, styles.dim, styles.hideNarrow)}>{p.diskSizeMb != null ? formatMemory(p.diskSizeMb) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {activeProject != null && (
          <div className={styles.drawer}>
            <div className={styles.drawerHead}>
              <span><Cpu size={13} /> {rows.find((p) => p.projectId === activeProject)?.name}</span>
              <button type="button" className={styles.iconBtn} onClick={() => setSelected(null)} aria-label="Close detail">
                <XCircle size={14} />
              </button>
            </div>
            <ChartState loading={detail.loading} empty={!detail.data} emptyText="No samples for this project yet." height={160}>
              <ProjectResourceCharts resources={detail.data} chartHeight={160} />
            </ChartState>
          </div>
        )}
      </Panel>
    </>
  );
}
