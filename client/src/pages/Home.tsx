import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Activity, AlertTriangle, ChevronDown, ChevronRight, Cpu, FolderDot, LayoutDashboard, Loader, RefreshCw } from "lucide-react";
import { api } from "../api/client";
import { TimeAgo } from "../components/TimeAgo";
import { actionLabel } from "../lib/actionLabels";
import { buildHomeModel, projectNeedsAttention, homeFreshness, type HomeGroup, type HomeIssue, type HomeState } from "../lib/homeStatus";
import { queryKeys } from "../lib/queryKeys";
import { cn } from "../lib/utils";
import styles from "./Home.module.scss";

const labels: Record<HomeState, string> = {
  ready: "Ready", down: "Down", problem: "Problem", paused: "Paused",
  "not-deployed": "Not deployed", unknown: "Unconfirmed",
};
const tones: Record<HomeState, string> = {
  ready: styles.good, down: styles.bad, problem: styles.warn, paused: styles.paused,
  "not-deployed": styles.muted, unknown: styles.unknown,
};
const states: HomeState[] = ["ready", "down", "problem", "paused", "not-deployed", "unknown"];

function alertHref(alert: HomeIssue): string {
  if (alert.projectId !== null) {
    if (alert.code === "project_deploy_failed") return `/projects/${alert.projectId}/deploys`;
    // Insights may have a persisted scope unrelated to the affected project.
    return `/projects/${alert.projectId}`;
  }
  if (alert.code === "host_nginx_down") return "/host/nginx";
  if (alert.code === "host_disk_low" || alert.code === "host_docker_down") return "/host/docker";
  return "/host";
}

function Stat({ label, value, sub, tone }: { label: string; value: number | string; sub: string; tone?: string }) {
  return <div className={styles.stat}>
    <span className={styles.dim}>{label}</span>
    <strong className={tone}>{value}</strong>
    <span className={styles.dim}>{sub}</span>
  </div>;
}

function Resource({ label, value }: { label: string; value: number | null | undefined }) {
  const valid = typeof value === "number" && Number.isFinite(value);
  return <div className={styles.resource}>
    <div className={styles.resourceLabel}><span>{label}</span><strong>{valid ? `${Math.round(value)}%` : "—"}</strong></div>
    {valid ? <progress max={100} value={Math.max(0, Math.min(100, value))} aria-label={label} className={cn(styles.meter, value >= 90 && styles.meterHigh)} />
      : <span className={styles.dim}>Unavailable</span>}
  </div>;
}

function Group({ group, stale }: { group: HomeGroup; stale: boolean }) {
  const [open, setOpen] = useState(true);
  const n = group.projects.length;
  const problems = group.projects.filter(projectNeedsAttention).length;
  return <section className={styles.panel}>
    <button type="button" className={styles.groupHeader} onClick={() => setOpen(v => !v)} aria-expanded={open}>
      <FolderDot size={16} />
      <strong>{group.name ?? "No group"}</strong>
      <span className={styles.dim}>{n} {n === 1 ? "project" : "projects"}</span>
      <span className={cn(styles.groupSummary, problems > 0 ? styles.warn : styles.dim)}>
        {stale ? `${n} unconfirmed` : problems > 0 ? `${problems} need attention` : group.counts.unknown > 0 ? `${group.counts.unknown} unconfirmed` : `${group.counts.ready}/${n} ready`}
      </span>
      {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
    </button>
    <div className={styles.groupBar} role="img" aria-label={states.filter(s => group.counts[s] > 0).map(s => `${group.counts[s]} ${labels[s]}`).join(", ")}>
      {states.filter(s => group.counts[s] > 0).map(s => <span key={s} className={tones[s]} style={{ flexGrow: group.counts[s] }} />)}
    </div>
    {open && <div className={styles.groupMembers}>
      {group.projects.map(p => <Link key={p.id} to={`/projects/${p.id}`} className={styles.project}>
        <span className={cn(styles.dot, tones[p.displayState])} />
        <span className={styles.projectName}>{p.name}</span>
        <span className={styles.projectMeta}>{labels[p.displayState]}{p.displayState !== "unknown" && p.containers.total > 0 ? ` · ${p.containers.running}/${p.containers.total} containers` : ""}</span>
        {p.alerts.length > 0 && <span className={styles.warn} title={p.alerts.map(a => a.message).join("\n")}>{p.alerts.length} {stale ? "last known " : ""}{p.alerts.length === 1 ? "condition" : "conditions"}</span>}
        <ChevronRight size={13} className={styles.dim} />
      </Link>)}
    </div>}
  </section>;
}

export default function Home() {
  const query = useQuery({
    queryKey: queryKeys.localStatus,
    queryFn: ({ signal }) => api.getLocalStatus(signal),
    gcTime: 0,
    refetchOnMount: "always",
    refetchInterval: 15_000,
    staleTime: 10_000,
    retry: false,
  });
  // Age the visible snapshot during stalled requests and offline periods.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick(tick => tick + 1), 5_000);
    return () => window.clearInterval(timer);
  }, []);
  const report = query.isFetchedAfterMount ? query.data : undefined;
  const { age, stale, hostStale } = report
    ? homeFreshness(report, query.dataUpdatedAt, Date.now(), query.isError)
    : { age: null, stale: true, hostStale: true };
  const model = report ? buildHomeModel(report, stale) : null;
  const host = report?.host;
  const affectedProjects = model?.groups.flatMap(g => g.projects).filter(projectNeedsAttention).length ?? 0;
  const hostConditions = model?.alerts.filter(a => a.scope === "host").length ?? 0;
  const trafficMissing = report?.projects.some(p => p.state === "ready" && p.traffic === null);
  return <main className="main main-wide">
    <div className={styles.header}>
      <h1 className="page-title"><LayoutDashboard size={20} />Home</h1>
      <div className={styles.headerActions}>
        <span className={styles.dim}>Local instance{report && !stale ? model?.dockerUnavailable ? " · Docker state unavailable" : " · Current status" : ""}</span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void query.refetch()} disabled={query.isFetching}>
          <RefreshCw size={14} className={query.isFetching ? "spin" : undefined} />Refresh
        </button>
      </div>
    </div>
    {!report && query.fetchStatus === "paused" ? <div className={styles.notice} role="status">Status refresh is waiting for a network connection.</div>
      : !report && (query.isPending || query.isFetching) ? <div className="empty" role="status"><Loader size={18} className="spin" /> Collecting status…</div>
      : !report || !model ? <div className={styles.notice} role="alert">Local status is unavailable. Try refreshing or check <Link to="/host" className="ext-link">Host</Link>. No health verdict can be made.</div>
      : <div className={styles.dashboard}>
        {stale && <div className={styles.notice} role="status">Status is stale or refresh failed. {age !== null ? `Last successful snapshot was about ${Math.round(age)} seconds ago.` : ""} Counts and alerts below are not confirmed current.</div>}
        <div className={styles.stats}>
          <Stat label="Projects" value={report.projects.length} sub={stale ? "Last known inventory" : "Local inventory"} />
          <Stat label="Ready" value={model.uncertain ? "—" : model.counts.ready} sub={model.uncertain ? "Unconfirmed" : `${model.counts.paused} paused · ${model.counts["not-deployed"]} not deployed`} tone={!model.uncertain && model.counts.ready > 0 ? styles.good : undefined} />
          <Stat label="Needs attention" value={stale ? "—" : model.alerts.length} sub={stale ? "Unconfirmed" : `${affectedProjects} projects · ${hostConditions} host conditions`} tone={!stale && model.alerts.length > 0 ? styles.warn : undefined} />
          <Stat label="Running actions" value={stale ? "—" : report.actions.length} sub={stale ? "Unconfirmed" : "Deploys and other operations"} />
        </div>
        <div className={styles.overview}>
          <section className={styles.panel}>
            <div className={styles.panelHeader}><Cpu size={15} /><h2>Host resources</h2><Link to="/host/hardware" className="ext-link">Host details</Link></div>
            <div className={styles.body}>
              {hostStale && <p className={styles.dim}>{host ? <>Last sample <TimeAgo ts={host.sampledAt} /> — not current.</> : "No host samples yet."}</p>}
              <div className={styles.resources}>
                <Resource label="CPU" value={hostStale ? null : host?.cpuPercent} />
                <Resource label="Memory" value={hostStale ? null : host?.memPercent} />
                <Resource label="Disk" value={hostStale ? null : host?.diskUsedPct} />
              </div>
              {!hostStale && host && <p className={styles.dim}>Sampled <TimeAgo ts={host.sampledAt} /></p>}
            </div>
          </section>
          <section className={styles.panel}>
            <div className={styles.panelHeader}><Activity size={15} /><h2>{stale ? "Last known actions" : "Running actions"}</h2><Link to="/logs" className="ext-link">Logs</Link></div>
            <div className={styles.body}>
              {report.actions.length === 0 ? <p className={styles.dim}>{stale ? "Current actions unconfirmed." : "Nothing running."}</p> :
                <ul className={styles.rows}>{report.actions.map(a => <li key={a.id}>
                  <Link to={a.projectId === null ? "/host" : `/projects/${a.projectId}`} className={styles.line}>
                    <Activity size={14} /><span>{a.projectName ? `${a.projectName}: ` : ""}{actionLabel(a.kind)}{a.phase ? ` · ${a.phase}` : ""}</span>
                    <span className={styles.dim}><TimeAgo ts={a.startedAt} /></span>
                  </Link>
                </li>)}</ul>}
            </div>
          </section>
        </div>
        <section className={styles.panel}>
          <div className={styles.panelHeader}><AlertTriangle size={15} /><h2>Needs attention</h2><span className={styles.dim}>{stale ? "Last known" : `${model.alerts.length} conditions`}</span></div>
          <div className={styles.body}>
            {model.alerts.length === 0 ? <p className={styles.dim}>{stale ? "Current alerts unavailable." : "No active conditions reported by available checks."}</p> :
              <ul className={styles.rows}>{model.alerts.map(a => <li key={a.id}>
                <Link to={alertHref(a)} className={styles.line}>
                  <AlertTriangle size={15} className={a.severity === "critical" ? styles.bad : styles.warn} />
                  <span><strong>{a.subject}</strong><span className={styles.alertMessage}>{a.message}</span></span>
                  <span className={cn(styles.severity, a.severity === "critical" ? styles.bad : styles.warn)}>{a.severity}</span>
                  <span className={styles.dim}>{a.since && <TimeAgo ts={a.since} />}</span><ChevronRight size={14} className={styles.dim} />
                </Link>
              </li>)}</ul>}
            {!stale && trafficMissing && <p className={styles.dim}>Some running projects have no recent attributable HTTP requests or available traffic telemetry. Traffic alerts may be incomplete; non-HTTP services need not have access logs.</p>}
          </div>
        </section>
        <div className={styles.groupTitle}><h2>Project groups</h2><Link to="/projects" className="ext-link">View all projects</Link></div>
        {model.groups.length === 0 ? <section className={styles.panel}><div className={styles.body}><p>{stale ? "Project inventory unconfirmed." : "No projects yet."}</p><Link to="/projects" className="ext-link">Set up a project</Link></div></section>
          : <div className={styles.groups}>{model.groups.map(g => <Group key={g.name === null ? "ungrouped" : `group:${g.name}`} group={g} stale={stale} />)}</div>}
      </div>}
  </main>;
}
