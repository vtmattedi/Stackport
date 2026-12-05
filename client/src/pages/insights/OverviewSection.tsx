import { Link } from "react-router-dom";
import { Activity, Radar } from "lucide-react";
import { SubShellSectionHeader } from "../../components/SubShell";
import {
  AreaChart, Area, BarChart, Bar, CartesianGrid, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer,
} from "recharts";
import { CHART_GRID_COLOR, CHART_TICK } from "../../lib/charts";
import { TimeAgo } from "../../components/TimeAgo";
import { useInsights } from "./InsightsContext";
import { useDeployMetrics, useTraffic } from "./data";
import {
  ChartState, CoverageNote, CURSOR_FILL, Notice, formatDay, formatHourBucket, formatMs, formatPct, Panel, SeriesLegend,
  SeriesTooltip, StatRow, StatTile, STATUS_COLORS,
} from "./shared";
import { splitSeries, statusRates } from "./traffic";
import styles from "./Insights.module.scss";

export default function OverviewSection() {
  const { periodLabel, hours } = useInsights();
  const deploys = useDeployMetrics();
  const traffic = useTraffic();
  const metrics = deploys.data;
  const requestsAvailable = !traffic.error && traffic.data?.available === true;
  const rates = statusRates(traffic.totals.statusCodes);
  const series = splitSeries(traffic.totals.timeSeries);
  const tickFormatter = traffic.data?.granularity === "day" ? formatDay : formatHourBucket;

  return <>
    <SubShellSectionHeader title="Historical overview" icon={Activity} description="Requests, errors, latency and deploys for the selected period." />
    {(traffic.error || traffic.data?.available === false) && <Notice tone="bad">Request history is unavailable.</Notice>}
    {deploys.error && <Notice tone="bad">Deployment history could not be loaded.</Notice>}
    <CoverageNote coverage={traffic.data?.coverage} hours={hours} periodLabel={periodLabel} />
    <StatRow>
      <StatTile label="Successful deploys" value={metrics?.deploys.success ?? "—"} total={metrics?.deploys.total}
        sub={metrics ? metrics.deploys.failed + " failed in " + periodLabel : "History unavailable"} />
      <StatTile label="Requests observed" value={requestsAvailable ? traffic.totals.requests.toLocaleString() : "—"} sub={periodLabel} />
      <StatTile label="Server errors" value={requestsAvailable ? rates.count5xx.toLocaleString() : "—"}
        sub={requestsAvailable && rates.total > 0 ? formatPct(rates.rate5xx) + " of observed requests" : undefined} />
      <StatTile label="P95 latency" value={requestsAvailable ? formatMs(traffic.totals.p95Ms) : "—"}
        sub={traffic.totals.approxLatency ? "Weighted across hosts" : undefined} />
    </StatRow>
      <div className={styles.grid2}>
        <Panel title="Requests" icon={Radar} meta={`last ${periodLabel}`} actions={<Link to="/insights/traffic" className={styles.panelLink}>Traffic →</Link>}>
          <ChartState loading={traffic.loading} empty={!requestsAvailable || series.every((p) => p.ok + p.client + p.server === 0)} emptyText={!requestsAvailable ? "Nginx access log not available." : "No requests in this window."}>
            <ResponsiveContainer width="100%" height={200}>
              <AreaChart data={series} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_COLOR} vertical={false} />
                <XAxis dataKey="ts" tick={CHART_TICK} tickFormatter={tickFormatter} minTickGap={24} />
                <YAxis tick={CHART_TICK} allowDecimals={false} />
                <Tooltip cursor={{ stroke: CHART_GRID_COLOR }} content={<SeriesTooltip labelFormatter={tickFormatter} />} />
                <Area type="monotone" dataKey="ok" name="2xx–3xx" stackId="r" stroke={STATUS_COLORS["2xx"]} fill={STATUS_COLORS["2xx"]} fillOpacity={0.25} />
                <Area type="monotone" dataKey="client" name="4xx" stackId="r" stroke={STATUS_COLORS["4xx"]} fill={STATUS_COLORS["4xx"]} fillOpacity={0.35} />
                <Area type="monotone" dataKey="server" name="5xx" stackId="r" stroke={STATUS_COLORS["5xx"]} fill={STATUS_COLORS["5xx"]} fillOpacity={0.45} />
                <Legend content={<SeriesLegend />} />
              </AreaChart>
            </ResponsiveContainer>
          </ChartState>
        </Panel>

        <Panel title="Deploys" icon={Activity} meta={`last ${periodLabel}`}>
          <ChartState loading={deploys.loading} empty={!metrics || metrics.deploys.byDay.length === 0} emptyText={deploys.error ? "Deployment history is unavailable." : "No deploys in this window."}>
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={metrics?.deploys.byDay ?? []} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_COLOR} vertical={false} />
                <XAxis dataKey="date" tickFormatter={formatDay} tick={CHART_TICK} />
                <YAxis tick={CHART_TICK} allowDecimals={false} />
                <Tooltip cursor={{ fill: CURSOR_FILL }} content={<SeriesTooltip labelFormatter={formatDay} />} />
                <Bar dataKey="success" name="Succeeded" stackId="d" fill={STATUS_COLORS["2xx"]} maxBarSize={36} />
                <Bar dataKey="failed" name="Failed" stackId="d" fill={STATUS_COLORS["5xx"]} radius={[2, 2, 0, 0]} maxBarSize={36} />
                <Legend content={<SeriesLegend />} />
              </BarChart>
            </ResponsiveContainer>
          </ChartState>
        </Panel>
      </div>

      {metrics && metrics.deploys.recentFailures.length > 0 && <Panel title="Recent failed deploys" icon={Activity}>
        <ul className={styles.attentionList}>
          {metrics.deploys.recentFailures.map((failure) => <li key={failure.id}>
            <Link className={styles.attentionItem} to={"/projects/" + failure.projectId + "/deploys"}>
              <strong>{failure.projectName}</strong><TimeAgo ts={failure.createdAt} />
            </Link>
          </li>)}
        </ul>
      </Panel>}
    </>;
}
