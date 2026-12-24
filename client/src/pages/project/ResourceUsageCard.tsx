import { memo, useEffect, useState } from "react";
import { api } from "../../api/client";
import type { ProjectResourceData, ProjectResourceHistoryPoint, ProjectResourceSampleEvent } from "../../api/types";
import { ResourceHistoryChart, type ResourceSeries } from "../../components/ResourceHistoryChart";
import { TimeAgo } from "../../components/TimeAgo";
import { useSocket } from "../../context/SocketContext";
import { formatMemory, formatPercentTick } from "../../lib/charts";
import { sampleIsStale } from "../../lib/homeStatus";
import styles from "./ProjectPage.module.scss";

const CPU: ResourceSeries<ProjectResourceHistoryPoint>[] = [
  { key: "cpuAvg", label: "Average", color: "#7d80ff" }, { key: "cpuMax", label: "Peak", color: "#b9bbff" },
];
const MEMORY: ResourceSeries<ProjectResourceHistoryPoint>[] = [
  { key: "memUsedMb", label: "Average", color: "#5fb7e8" }, { key: "memUsedMaxMb", label: "Peak", color: "#b5dcf3" },
];
const NETWORK: ResourceSeries<ProjectResourceHistoryPoint>[] = [
  { key: "netRxMb", label: "In", color: "#4fbfb3" }, { key: "netTxMb", label: "Out", color: "#a6e0d9" },
];
const DISK: ResourceSeries<{ ts: string; sizeMb: number }>[] = [{ key: "sizeMb", label: "Project folder", color: "#c28cf0" }];
const HOURS = 24;
const HEIGHT = 170;

// Recharts redraws its whole SVG on every render, so charts only render when their history changes.
const Charts = memo(function Charts({ resources, more }: { resources: ProjectResourceData; more: boolean }) {
  const disk = resources.diskSize.history.map((point) => ({ ts: point.ts, sizeMb: point.sizeBytes / (1024 * 1024) }));
  return more ? (
    <div className={styles.charts}>
      <ResourceHistoryChart title="Network, per 5 minutes" history={resources.history} series={NETWORK} format={formatMemory} emptyText="No history yet." height={HEIGHT} />
      <ResourceHistoryChart title="Project folder" history={disk} series={DISK} format={formatMemory} emptyText="No history yet." height={HEIGHT} />
    </div>
  ) : (
    <div className={styles.charts}>
      <ResourceHistoryChart title="CPU" history={resources.history} series={CPU} format={formatPercentTick} emptyText="No history yet." height={HEIGHT} />
      <ResourceHistoryChart title="Memory" history={resources.history} series={MEMORY} format={formatMemory} emptyText="No history yet." height={HEIGHT} />
    </div>
  );
});

/** What the project uses, now and over the last day. Owns its live samples so they redraw this card and not the page. */
export function ResourceUsageCard({ projectId }: { projectId: number }) {
  const { latest, history, state, stale } = useProjectUsage(projectId);
  const [more, setMore] = useState(false);
  const limit = latest?.memConfiguredLimitMb;
  return (
    <section className={styles.block} aria-labelledby="usage-heading">
      <header>
        <h2 id="usage-heading">CPU and memory</h2>
        <span className={styles.aside}>last 24 hours</span>
      </header>
      {!latest ? <p className={styles.quiet} role="status">{state === "loading" ? "Loading…" : state === "failed" ? "The figures could not be loaded." : "No figures yet. They appear a few minutes after the first deploy."}</p>
        : <dl className={styles.figures}>
          <div><dt>CPU</dt><dd>{latest.cpuPercent.toFixed(1)}%</dd></div>
          <div><dt>Memory</dt><dd>{formatMemory(latest.memUsedMb)}</dd></div>
          {(limit != null || latest.memLimitScope === "none") && <div><dt>Memory limit</dt><dd>{limit != null ? <>{formatMemory(limit)}{latest.memLimitScope === "some" && <small> on some containers</small>}</> : "None set"}</dd></div>}
          {latest.memHostPercent != null && <div><dt>Of this server's memory</dt><dd>{latest.memHostPercent.toFixed(1)}%</dd></div>}
          {stale && <div className={styles.stale}><dt>Last measured</dt><dd><TimeAgo ts={latest.sampledAt} /></dd></div>}
        </dl>}
      {history && <>
        <Charts resources={history} more={false} />
        <details className={styles.moreCharts} onToggle={(event) => setMore(event.currentTarget.open)}>
          <summary>Network and disk</summary>
          {more && <Charts resources={history} more />}
        </details>
      </>}
    </section>
  );
}

const BUCKET_MS = 5 * 60_000;

function useProjectUsage(projectId: number) {
  const { on, off } = useSocket();
  const [history, setHistory] = useState<ProjectResourceData | null>(null);
  const [latest, setLatest] = useState<ProjectResourceData["latest"]>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [now, setNow] = useState(Date.now);

  // A sample arrives over the socket the moment it is taken. The history is kept in 5-minute steps on
  // the server, so it is only read again when a sample starts a new one.
  useEffect(() => {
    let cancelled = false;
    let bucket: number | null = null;
    const load = () => void api.getProjectResources(projectId, HOURS).then((data) => {
      if (cancelled) return;
      setHistory(data);
      setLatest((shown) => shown && (!data.latest || Date.parse(shown.sampledAt) > Date.parse(data.latest.sampledAt)) ? shown : data.latest);
      setState("ready");
    }).catch(() => { if (!cancelled) setState("failed"); });
    load();
    const handler = (event: ProjectResourceSampleEvent) => {
      if (event.projectId !== projectId) return;
      setLatest(event.sample);
      setNow(Date.now());
      const next = Math.floor(Date.parse(event.sample.sampledAt) / BUCKET_MS);
      if (next !== bucket) load();
      bucket = next;
    };
    on<ProjectResourceSampleEvent>("project:resource-sample", handler);
    const clock = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(clock);
      off<ProjectResourceSampleEvent>("project:resource-sample", handler);
    };
  }, [projectId, on, off]);
  return { history, latest, state, stale: latest ? sampleIsStale(latest.sampledAt, now) : false };
}
