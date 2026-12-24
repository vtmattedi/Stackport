import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { ExternalLink, Loader } from "lucide-react";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router-dom";
import type { Instance, ProjectView } from "../../api/types";
import { ProjectGlyph } from "../../components/ProjectGlyph";
import { RunLog } from "../../components/RunLog";
import { StatusAge } from "../../components/StatusAge";
import { LinkTabs } from "../../components/SubShell";
import { TimeAgo } from "../../components/TimeAgo";
import { useDeployPanel } from "../../components/deploy/DeployPanel";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { jsonEqual, useSystemSelector } from "../../context/SystemContext";
import { useLocalTelemetry } from "../../hooks/useLocalTelemetry";
import { actionLabel, isListedDeployment } from "../../lib/actionLabels";
import { formatEta } from "../../lib/format";
import { PROJECT_TABS, projectPath, resolveProjectTab, type ProjectTab } from "../../lib/projectRoutes";
import { explainProjectStatus, findProjectStack, isUnchecked, projectStatusLabel } from "../../lib/projectStatus";
import { cn } from "../../lib/utils";
import { InstanceSwitch } from "./InstanceSwitch";
import { ProjectActions } from "./ProjectActions";
import { ProjectPageProvider, useProjectPage, type ProjectPageState } from "./ProjectContext";
import { useProjectDomains, useProjectQuery, useProjectRepoAction } from "./useProjectData";
import styles from "./ProjectPage.module.scss";

const TAB: Record<ProjectTab, React.LazyExoticComponent<() => ReactNode>> = {
  overview: lazy(() => import("./OverviewTab")),
  deployments: lazy(() => import("./DeploymentsTab")),
  logs: lazy(() => import("./LogsTab")),
  variables: lazy(() => import("./VariablesTab")),
  domains: lazy(() => import("./DomainsTab")),
  settings: lazy(() => import("./settings/SettingsTab")),
};

const Loading = () => <div className="empty" style={{ padding: 48 }}><Loader size={22} className="spin" aria-label="Loading" /></div>;

/** A project, whole: one page for the project and the instance being looked at. */
export default function ProjectPage() {
  const { id, tab: rawTab } = useParams();
  const [params] = useSearchParams();
  const { search, hash } = useLocation();
  const projects = useSystemSelector((snap) => snap.projects);
  const project = useMemo(() => projects?.find((item) => item.id === Number(id)) ?? null, [projects, id]);
  const resolved = resolveProjectTab(rawTab);
  if (!resolved) return <Navigate to={`/projects/${id}${search}`} replace />;
  if (resolved.moved) return <Navigate to={`/projects/${id}${resolved.tab === "overview" ? "" : `/${resolved.tab}`}${search}${hash}`} replace />;

  if (projects === null) return <main className="main main-wide"><Loading /></main>;
  if (!project) return <Missing>This project does not exist any more, or you do not have access to it.</Missing>;
  const instance = project.instances.find((item) => item.id === Number(params.get("instance")))
    ?? project.instances.find((item) => item.isPrimary) ?? project.instances[0];
  if (!instance) return <Missing>{project.name} is still being set up. Its page opens when the setup is done.</Missing>;
  // Keyed, so nothing typed or opened for one instance is carried to another.
  return <InstancePage key={instance.id} project={project} listed={instance} tab={resolved.tab} />;
}

function Missing({ children }: { children: ReactNode }) {
  return <main className="main main-wide"><Alert variant="destructive"><AlertDescription>{children}</AlertDescription></Alert></main>;
}

function InstancePage({ project, listed, tab }: { project: ProjectView; listed: Instance; tab: ProjectTab }) {
  const telemetry = useLocalTelemetry();
  const { project: loaded, setProject: setInstance } = useProjectQuery(listed.id);
  const instance = loaded ?? listed;
  const [domains, setDomains] = useProjectDomains(listed.id, true);
  const { running } = useProjectRepoAction(listed.id, true);
  const siblings = useMemo(() => [...project.instances].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.instanceName.localeCompare(b.instanceName)), [project.instances]);
  // Docker's state arrives every few seconds; the usage figures in it are left out so the page only redraws for a real change.
  const docker = useSystemSelector((snap) => {
    const data = snap.system?.docker;
    if (!data) return null;
    const stack = data.available ? findProjectStack(instance, data.stacks) : null;
    return { available: data.available, reason: data.reason ?? null, stack: stack && { ...stack, containers: stack.containers.map((item) => ({ ...item, stats: null })) } };
  }, jsonEqual);
  const observed = telemetry.projects.get(instance.id);
  const state = useMemo<ProjectPageState>(() => ({
    project, instance, setInstance, siblings, domains, setDomains, docker, running, observed,
    status: observed?.displayState ?? "unknown",
    path: (to, section) => projectPath(instance, to, section),
  }), [project, instance, setInstance, siblings, domains, setDomains, docker, running, observed]);
  const Tab = TAB[tab];

  return (
    <ProjectPageProvider value={state}>
      <main className="main main-wide">
        <Header />
        <div className={styles.tabs}><LinkTabs label="Project" tabs={PROJECT_TABS.map(({ id, label }) => ({ to: state.path(id), label, active: id === tab }))} /></div>
        <Suspense fallback={<Loading />}><Tab /></Suspense>
      </main>
    </ProjectPageProvider>
  );
}

function Header() {
  const { project, instance, siblings, domains, status, observed, docker } = useProjectPage();
  const site = domains[0] ?? instance.domains?.[0];
  const { stale, age, checking } = useLocalTelemetry();
  const why = explainProjectStatus(observed);
  return (
    <>
      <header className={styles.header}>
        <ProjectGlyph status={status} plates={docker?.stack?.containers.length || observed?.containers.total || 1} size={46} />
        <div className={styles.heading}>
          <h1>{project.name}</h1>
          <div className={styles.facts}>
            <span className={styles.status} data-status={status}><span>{projectStatusLabel(status)}{isUnchecked(observed) && <i title="Nothing asks the app itself. Set a health check in Settings.">, not checked</i>}</span></span>
            <StatusAge stale={stale} age={age} checking={checking} />
            {site && <a className={cn("mono", styles.site)} href={`${site.useSsl ? "https" : "http"}://${site.domain}`} target="_blank" rel="noreferrer">{site.domain}<ExternalLink size={12} aria-hidden="true" /></a>}
            {instance.desiredBranch && siblings.length === 1 && <span className={cn("mono", styles.branch)}>{instance.desiredBranch}</span>}
          </div>
        </div>
        {siblings.length > 1 && <InstanceSwitch />}
        <ProjectActions />
      </header>
      {why && <p className={styles.reason} data-status={status} role="status">{why}</p>}
      <RunStrip />
    </>
  );
}

/** One line for what is happening to this project now, or for a last run that went wrong. */
function RunStrip() {
  const { instance, running, path } = useProjectPage();
  const [shown, setShown] = useState<string | null>(null);
  const { last } = useProjectRepoAction(instance.id, true);
  const openPanel = useDeployPanel();
  if (running) {
    const eta = formatEta(running.estimate?.etaSeconds);
    return (
      <div className={styles.strip} role="status">
        <Loader size={15} className="spin" aria-hidden="true" />
        <span>{actionLabel(running.kind)} is running{running.estimate?.percent != null ? `, ${running.estimate.percent}%` : ""}{eta ? `, ${eta}` : ""}</span>
        <Button type="button" variant="outline" size="sm" onClick={() => openPanel({ mode: "follow", instance })}>Watch it</Button>
      </div>
    );
  }
  if (!last || last.ok !== false || last.meta?.["cancelledByUser"] === true) return null;
  return (
    <>
      <div className={styles.strip} data-tone="bad">
        <span>{actionLabel(last.kind)} failed <TimeAgo ts={last.completedAt} /></span>
        {isListedDeployment(last.kind) ? <Button asChild variant="outline" size="sm"><Link to={path("deployments")}>See why</Link></Button>
          : <Button type="button" variant="outline" size="sm" aria-expanded={shown === last.id} onClick={() => setShown(shown === last.id ? null : last.id)}>{shown === last.id ? "Hide" : "See why"}</Button>}
      </div>
      {shown === last.id && <RunLog id={last.id} failed />}
    </>
  );
}
