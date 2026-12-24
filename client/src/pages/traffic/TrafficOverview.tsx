import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Link } from "react-router-dom";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { NginxDomainStat } from "../../api/types";
import { Sparkline } from "../../components/Sparkline";
import { Button } from "../../components/ui/button";
import { Segmented } from "../../components/ui/segmented";
import { CHART_GRID_COLOR, CHART_TICK } from "../../lib/charts";
import card from "../overview/Overview.module.scss";
import { useRequestSample, useTraffic } from "./data";
import { CoverageNote, formatBytes, formatDay, formatHourBucket, formatMs, formatPct, SeriesTooltip, STATUS_COLORS, TrafficUnavailable } from "./shared";
import styles from "./Traffic.module.scss";
import { maskIp, splitSeries, statusRates, trafficDetailsHref } from "./traffic";
import { useScope, useTrafficFilters } from "./TrafficContext";

const SORTS = [{ value: "requests", label: "Busiest" }, { value: "errors", label: "Most errors" }, { value: "latency", label: "Slowest" }] as const;
type Sort = (typeof SORTS)[number]["value"];
const SERIES = [
  { key: "ok", name: "Answered", color: STATUS_COLORS["2xx"] },
  { key: "client", name: "Refused or not found", color: STATUS_COLORS["4xx"] },
  { key: "server", name: "Server errors", color: STATUS_COLORS["5xx"] },
] as const;

/** Traffic > Overview: how much, how fast, how often it fails, and which hostname it is about. */
export default function TrafficOverview() {
  const { periodLabel, hours } = useTrafficFilters();
  const traffic = useTraffic();
  const [sort, setSort] = useState<Sort>("requests");
  const totals = traffic.totals;

  if (traffic.error || traffic.data?.available === false) return <TrafficUnavailable reason={traffic.data?.error} />;

  const rates = statusRates(totals.statusCodes);
  const series = splitSeries(totals.timeSeries);
  const tick = traffic.data?.granularity === "day" ? formatDay : formatHourBucket;
  const bots = totals.requests > 0 ? Math.round((totals.botRequests / totals.requests) * 100) : 0;
  const known = !traffic.loading;
  const sums = { ok: rates.total - rates.count5xx - Math.round((rates.rate4xx * rates.total) / 100), client: Math.round((rates.rate4xx * rates.total) / 100), server: rates.count5xx };
  const figures = [
    { label: "Requests", value: totals.requests.toLocaleString(), note: totals.uniqueIps == null ? "Requests" : `Requests from ${totals.uniqueIps.toLocaleString()} visitors${bots ? `, ${bots}% bots` : ""}`, color: "#7d80ff", values: series.map((point) => point.ok + point.client + point.server) },
    { label: "Response time", value: formatMs(totals.p95Ms), note: `95% answer within this${totals.p50Ms == null ? "" : `, half in ${formatMs(totals.p50Ms)}`}`, color: "#5fb7e8", values: [] },
    { label: "Server errors", value: formatPct(rates.rate5xx, rates.rate5xx > 0 && rates.rate5xx < 1 ? 2 : 1), note: `Server errors, ${rates.count5xx.toLocaleString()} in ${periodLabel}`, color: "#ff7a70", values: series.map((point) => point.server), high: rates.rate5xx > 1 },
    { label: "Sent", value: formatBytes(totals.bytes), note: "Sent to visitors", color: "#c28cf0", values: [] },
  ];
  const value = (domain: NginxDomainStat) => sort === "requests" ? domain.requests : sort === "errors" ? statusRates(domain.statusCodes).rate5xx : domain.p95ResponseMs ?? 0;
  const domains = [...totals.domains].sort((a, b) => value(b) - value(a) || b.requests - a.requests);
  const top = Math.max(0, ...domains.map(value));

  return (
    <>
      <section className={card.vitals} style={{ margin: 0 }} aria-label={`Traffic in the last ${periodLabel}`}>
        {figures.map(({ label, value: shown, note, color, values, high }) => (
          <div key={label} className={card.vital} data-high={high || undefined}>
            <strong>{known ? shown : "—"}</strong><span>{note}</span>
            <Sparkline values={values} color={color} className={card.vitalLine} />
          </div>
        ))}
      </section>

      <section className={card.card} aria-labelledby="requests-heading">
        <header className="flex-wrap"><h2 id="requests-heading">Requests</h2>
          {rates.total > 0 && <div className={styles.legend}>{SERIES.map(({ key, name, color }) => <span key={key} style={{ "--c": color } as React.CSSProperties}><i />{name} <b>{sums[key].toLocaleString()}</b></span>)}</div>}</header>
        <div className={styles.chart}>
          {totals.requests === 0 ? <p className={styles.empty}>{traffic.loading ? "Loading…" : `No requests in the last ${periodLabel}.`}</p> : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series} margin={{ top: 6, right: 0, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_COLOR} vertical={false} />
                <XAxis dataKey="ts" tick={CHART_TICK} tickFormatter={tick} minTickGap={28} tickLine={false} />
                <YAxis width="auto" tick={CHART_TICK} allowDecimals={false} tickLine={false} axisLine={false} />
                <Tooltip cursor={{ stroke: CHART_GRID_COLOR }} content={<SeriesTooltip labelFormatter={tick} />} />
                {SERIES.map(({ key, name, color }) => <Area key={key} type="monotone" dataKey={key} name={name} stackId="requests" stroke={color} fill={color} fillOpacity={0.22} isAnimationActive={false} />)}
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>

      <section className={card.card} aria-labelledby="hosts-heading">
        <header className="flex-wrap"><h2 id="hosts-heading">Hostnames</h2><Segmented label="Order" value={sort} options={SORTS} onChange={setSort} /></header>
        {domains.length === 0 ? <p className={styles.empty}>{traffic.loading ? "Loading…" : "Nobody visited a hostname in this period."}</p>
          : <ul className={styles.ranked}>{domains.map((domain) => <HostRow key={domain.host} domain={domain} share={top > 0 ? value(domain) / top : 0} />)}</ul>}
      </section>

      {totals.topPaths.length > 0 && <section className={card.card} aria-labelledby="paths-heading">
        <header><h2 id="paths-heading">Most requested paths</h2></header>
        <Paths paths={totals.topPaths.slice(0, 12)} wide />
      </section>}
      <CoverageNote coverage={traffic.data?.coverage} hours={hours} periodLabel={periodLabel} />
    </>
  );
}

function Paths({ paths, wide }: { paths: { path: string; count: number }[]; wide?: boolean }) {
  const top = paths[0]?.count ?? 1;
  return <ul className={wide ? `${styles.paths} ${styles.wide}` : styles.paths}>{paths.map(({ path, count }) => (
    <li key={path}><span className={styles.mono} title={path}>{path}</span><span>{count.toLocaleString()}</span><i className={styles.bar} style={{ width: `${(count / top) * 100}%` }} /></li>
  ))}</ul>;
}

function HostRow({ domain, share }: { domain: NginxDomainStat; share: number }) {
  const { hostOwner, appDomain } = useScope();
  const [open, setOpen] = useState(false);
  const host = domain.host.toLowerCase();
  const owner = hostOwner.get(host);
  const rates = statusRates(domain.statusCodes);
  return (
    <li>
      <button type="button" className={styles.rank} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={styles.name}>{domain.host}<small>{owner?.name ?? (host === appDomain ? "This console" : "No project uses it")}</small></span>
        <span className={styles.track}><i className={styles.bar} style={{ width: `${share * 100}%` }} /></span>
        <span className={styles.figure}>{domain.requests.toLocaleString()}<small className={styles.extra}>requests</small></span>
        <span className={`${styles.figure} ${styles.extra}`} data-bad={rates.rate5xx > 1 || undefined}>{formatPct(rates.rate5xx)}<small>errors</small></span>
        <span className={`${styles.figure} ${styles.extra}`}>{formatMs(domain.p95ResponseMs)}<small>p95</small></span>
        <ChevronDown size={16} />
      </button>
      {open && <HostDetails domain={domain} instanceId={owner?.id} />}
    </li>
  );
}

function HostDetails({ domain, instanceId }: { domain: NginxDomainStat; instanceId?: number }) {
  const { maskIps } = useTrafficFilters();
  const host = domain.host.toLowerCase();
  const sample = useRequestSample(host);
  const rates = statusRates(domain.statusCodes);
  const sources = useMemo(() => {
    const count = new Map<string, number>();
    for (const { ip } of sample.entries) count.set(ip, (count.get(ip) ?? 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1]).slice(0, 5);
  }, [sample.entries]);
  return (
    <div className={styles.details}>
      <div><h3>Most requested paths</h3><Paths paths={domain.topPaths.slice(0, 6)} /></div>
      <div><h3>Most frequent visitors, lately</h3>
        {sources.length === 0 ? <p className={styles.note}>{sample.loading ? "Loading…" : "None in the latest requests."}</p> : <dl>{sources.map(([ip, count]) => <div key={ip}><dt className="mono">{maskIp(ip, maskIps)}</dt><dd>{count}</dd></div>)}</dl>}</div>
      <div className="grid content-start gap-3">
        <dl>
          <div><dt>Visitors</dt><dd>{(domain.uniqueIps ?? 0).toLocaleString()}</dd></div>
          <div><dt>Server errors</dt><dd>{rates.count5xx.toLocaleString()}</dd></div>
          <div><dt>Refused or not found</dt><dd>{formatPct(rates.rate4xx)}</dd></div>
          <div><dt>95% answer within</dt><dd>{formatMs(domain.p95ResponseMs)}</dd></div>
          <div><dt>Sent</dt><dd>{formatBytes(domain.bytes)}</dd></div>
        </dl>
        <div className={styles.chips}>
          <Button asChild variant="outline" size="sm"><Link to={trafficDetailsHref("requests", { host })}>Requests</Link></Button>
          <Button asChild variant="outline" size="sm"><Link to={trafficDetailsHref("anomalies", { host })}>Anomalies{sample.flagged.length ? ` (${sample.flagged.length})` : ""}</Link></Button>
          {instanceId !== undefined && <Button asChild variant="outline" size="sm"><Link to={`/instances/${instanceId}`}>Project</Link></Button>}
        </div>
      </div>
    </div>
  );
}
