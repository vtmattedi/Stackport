import { useId, useState } from "react";
import { Link } from "react-router-dom";
import { Activity, AlertTriangle, ChevronDown, ChevronRight, Cpu, FolderDot, LayoutDashboard, Loader } from "lucide-react";
import { TimeAgo } from "../components/TimeAgo";
import { AppSelect } from "../components/AppSelect";
import { Field } from "../components/ui/field";
import { ProjectClassificationFilters } from "../components/ProjectClassificationFields";
import { emptyClassification, matchesClassification } from "../lib/projectClassification";
import { actionLabel } from "../lib/actionLabels";
import { buildHomeModel, projectNeedsAttention, type HomeGroup, type HomeIssue, type HomeState } from "../lib/homeStatus";
import { useHomeStatus } from "../hooks/useHomeStatus";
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
const countLabel = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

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
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const n = group.projects.length;
  const problems = group.projects.filter(projectNeedsAttention).length;
  const present = states.filter(state => group.counts[state] > 0);
  const shown = open ? group.projects : group.projects.filter(projectNeedsAttention).slice(0, 3);
  return <section className={styles.panel}>
    <button type="button" className={styles.groupHeader} onClick={() => setOpen(v => !v)} aria-expanded={open} aria-controls={detailsId}>
      <FolderDot size={17} />
      <span className={styles.groupName}><strong>{group.name ?? "Ungrouped projects"}</strong><span className={styles.dim}>{n} {n === 1 ? "project" : "projects"}</span></span>
      {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
    </button>
    <div className={styles.groupStatus}>
      <div className={styles.groupNumbers}>
        <span>{stale || group.counts.unknown > 0 ? `${group.counts.unknown} unconfirmed` : `${group.counts.ready}/${n} ready`}</span>
        {problems > 0 && <span className={styles.warn}>{stale ? `${problems} affected at last check` : `${problems} need attention`}</span>}
      </div>
      <div className={styles.groupBar} aria-hidden="true">
        {present.map(s => <span key={s} className={tones[s]} style={{ flexGrow: group.counts[s] }} />)}
      </div>
      <ul className={styles.groupLegend}>{present.map(state => <li key={state}><span className={cn(styles.dot, tones[state])} />{group.counts[state]} {labels[state]}</li>)}</ul>
    </div>
    <div id={detailsId} className={styles.groupMembers} hidden={shown.length === 0}>
      {shown.map(p => <Link key={p.id} to={`/projects/${p.id}`} className={styles.project}>
        <span className={cn(styles.dot, tones[p.displayState])} />
        <span className={styles.projectName}>{p.name}</span>
        <span className={styles.projectMeta}>{labels[p.displayState]}{p.displayState !== "unknown" && p.containers.total > 0 ? ` · ${p.containers.running}/${p.containers.total} containers` : ""}</span>
        {p.alerts.length > 0 && <span className={styles.warn} title={p.alerts.map(a => a.message).join("\n")}>{p.alerts.length} {stale ? "last known " : ""}{p.alerts.length === 1 ? "condition" : "conditions"}</span>}
        <ChevronRight size={13} className={styles.dim} />
      </Link>)}
    </div>
  </section>;
}

export default function Home() {
  const { report, connected, unavailable, age, stale, hostStale } = useHomeStatus();
  const [classificationFilter, setClassificationFilter] = useState(emptyClassification);
  const [groupFilter, setGroupFilter] = useState("");
  const model = report ? buildHomeModel(report, stale) : null;
  const groupOptions = model?.groups.map(({ name }) => ({ value: JSON.stringify(name), label: name ?? "Ungrouped projects" })) ?? [];
  const inventory = report?.projects.filter(project => (!groupFilter || JSON.stringify(project.group) === groupFilter)
    && matchesClassification(project.classification, classificationFilter)) ?? [];
  const groups = model && report && inventory.length !== report.projects.length
    ? buildHomeModel({ ...report, projects: inventory }, stale).groups : model?.groups ?? [];
  const host = report?.host;
  const affectedProjects = model?.groups.flatMap(g => g.projects).filter(projectNeedsAttention).length ?? 0;
  const hostConditions = model?.alerts.filter(a => a.scope === "host").length ?? 0;
  const trafficMissing = report?.projects.some(p => p.state === "ready" && p.traffic === null);
  return <main className={cn("main main-wide", styles.home)}>
    <div className={styles.header}>
      <h1 className="page-title"><LayoutDashboard size={20} />Home</h1>
      <div className={styles.headerActions}>
        <span className={cn(styles.connection, !stale ? styles.good : styles.warn)} role="status">
          <span className={styles.dot} />
          {!connected ? (report ? "Disconnected · reconnecting" : "Connecting") : stale ? (report || unavailable ? "Stale" : "Waiting for status") : "Live"}
        </span>
      </div>
    </div>
    {!report && !unavailable ? <div className="empty" role="status"><Loader size={18} className="spin" /> {connected ? "Collecting status…" : "Waiting for a connection…"}</div>
      : !report || !model ? <div className={styles.notice} role="alert">Local status is unavailable. Check <Link to="/host" className="ext-link">Host</Link> for diagnostics.</div>
      : <div className={styles.dashboard}>
        {stale && <div className={styles.notice} role="status">{age !== null ? `Last confirmed status was about ${Math.round(age)} seconds ago. ` : ""}Counts and alerts below are from the last available snapshot.</div>}
        {!stale && Object.entries(report.telemetry ?? {}).filter(([, source]) => source.error).map(([name, source]) => (
          <div className={styles.notice} role="status" key={name}>{source.error} {source.lastSuccessAt && <>Last successful collection <TimeAgo ts={source.lastSuccessAt} />.</>}</div>
        ))}
        <div className={styles.stats}>
          <Stat label="Projects" value={report.projects.length} sub={stale ? "Last known inventory" : "Local inventory"} />
          <Stat label="Ready" value={model.uncertain ? "—" : `${model.counts.ready} / ${report.projects.length}`} sub={model.uncertain ? "Unconfirmed" : `${model.counts.paused} paused · ${model.counts["not-deployed"]} not deployed`} tone={!model.uncertain && model.counts.ready > 0 ? styles.good : undefined} />
          <Stat label="Needs attention" value={stale ? "—" : model.alerts.length} sub={stale ? "Unconfirmed" : `${countLabel(affectedProjects, "project")} · ${countLabel(hostConditions, "host condition")}`} tone={!stale && model.alerts.length > 0 ? styles.warn : undefined} />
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
          <div className={styles.panelHeader}><AlertTriangle size={15} /><h2>Needs attention</h2><span className={styles.dim}>{stale ? "Last known" : countLabel(model.alerts.length, "condition")}</span></div>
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
            {!stale && trafficMissing && <p className={styles.dim}>Some running projects have no attributable HTTP telemetry. Traffic alerts may be incomplete.</p>}
          </div>
        </section>
        </div>
        {report.actions.length > 0 && <section className={styles.panel}>
          <div className={styles.panelHeader}><Activity size={15} /><h2>{stale ? "Last known actions" : "Running actions"}</h2><Link to="/logs" className="ext-link">Logs</Link></div>
          <div className={styles.body}>
            <ul className={styles.rows}>{report.actions.map(a => <li key={a.id}>
              <Link to={a.projectId === null ? "/host" : `/projects/${a.projectId}`} className={styles.line}>
                <Activity size={14} /><span>{a.projectName ? `${a.projectName}: ` : ""}{actionLabel(a.kind)}{a.phase ? ` · ${a.phase}` : ""}</span>
                <span className={styles.dim}><TimeAgo ts={a.startedAt} /></span>
              </Link>
            </li>)}</ul>
          </div>
        </section>}
        <div className={styles.groupTitle}><h2>Project groups</h2><Link to="/projects" className="ext-link">View all projects</Link></div>
        <div className="flex flex-wrap items-end gap-2">
          {(groupOptions.length > 1 || groupFilter) && <Field label="Group" htmlFor="home-group" className="min-w-32 sm:max-w-60">
            <AppSelect id="home-group" value={groupFilter} onValueChange={setGroupFilter} options={[{ value: "", label: "Any" }, ...groupOptions]} />
          </Field>}
          <ProjectClassificationFilters projects={report.projects} value={classificationFilter} onChange={setClassificationFilter} />
        </div>
        {groups.length === 0 ? <section className={styles.panel}><div className={styles.body}><p>{stale ? "Project inventory unconfirmed." : report.projects.length ? "No projects match these filters." : "No projects yet."}</p>{!report.projects.length && <Link to="/projects" className="ext-link">Set up a project</Link>}</div></section>
          : <div className={styles.groups}>{groups.map(g => <Group key={g.name === null ? "ungrouped" : `group:${g.name}`} group={g} stale={stale} />)}</div>}
      </div>}
  </main>;
}
