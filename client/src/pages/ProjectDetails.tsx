import { PolicyViolations } from "./project/PolicyViolations";
import { useDiscardUnsavedChanges } from "../components/UnsavedChanges";
import { RevisionPreview, useDeployWithPreview } from "../components/RevisionPreview";
import { lazy, memo, Suspense, useEffect, useMemo, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { Tabs, TabsList, TabsTrigger } from "../components/ui/tabs";
import {
  ArrowLeft, Box, ExternalLink, FileText, FolderDot, GitBranch,
  Loader, Pause, Play, Plus, RefreshCw, ScrollText, Square, Trash2, Upload, X, GitCommit, Activity,
  SquareTerminal, Radio, KeyRound, Rocket,
} from "lucide-react";
import { AppSelect } from "../components/AppSelect";
import { SectionPicker } from "../components/SectionPicker";
import { ServiceError } from "../components/ServiceError";
import { ExpandableCard } from "../components/ExpandableCard";
import { ProjectOrganizationMeta } from "../components/ProjectOrganizationMeta";
import { ProjectResourceCharts as ProjectResourceChartsBase } from "../components/ProjectResourceCharts";
// The terminal dialogs pull in xterm (~90 KB gzipped); load it only when one opens.
const ContainerShellDialog = lazy(() => import("../components/ContainerShellDialog").then((m) => ({ default: m.ContainerShellDialog })));
const ContainerLogDialog = lazy(() => import("../components/ContainerLogDialog").then((m) => ({ default: m.ContainerLogDialog })));
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../components/ui/tooltip";
import { useConfirm } from "../components/ConfirmDialog";
import { Button } from "../components/ui/button";
import { Hint } from "../components/ui/text";
import { api, ApiError } from "../api/client";
import type {
  ContainerInfo,
  ProjectResourceData,
  ProjectResourceSampleEvent,
  ProjectDeploymentRevision,
} from "../api/types";
import { useSocket } from "../context/SocketContext";
import { jsonEqual, useSystemActions, useSystemSelector } from "../context/SystemContext";
import { waitForActionResult } from "../context/ActionTracker";
import { formatShortDateTime, formatTimeAgo } from "../lib/format";
import { formatMemory } from "../lib/charts";
import { parseAnsi } from "../lib/ansi";
import { expectedComposeProjectName, explainProjectStatus, findProjectStack, healthMonitoredContainers, projectStatusLabel, type ProjectStatusKind } from "../lib/projectStatus";
import { useLocalTelemetry } from "../hooks/useLocalTelemetry";
import { sampleIsStale } from "../lib/homeStatus";
import { projectTriggerLabel, sourceControlPath } from "../lib/sourceControl";
import { cn } from "../lib/utils";
import { actionLabel, isCancelableProjectAction } from "../lib/actionLabels";
import { notify } from "../lib/notify";
import styles from "./ProjectDetails.module.scss";
import { TimeAgo } from "../components/TimeAgo";
import { ActionResult, type FinishedAction } from "./project/ActionLog";
import {
  useProjectDeploys,
  useProjectDomains,
  useProjectQuery,
  useProjectRepoAction,
  useProjectRevisions,
} from "./project/useProjectData";
import { DeploymentsCard } from "./project/DeploymentsCard";
import { EnvironmentSection } from "./project/EnvironmentSection";
import { SettingsTab } from "./project/SettingsTab";
import { DomainsTab } from "./project/DomainsTab";
import { PublicTcpSection } from "./project/PublicTcpSection";
import { DetailRow } from "./project/shared";




// Recharts redraws its SVG on every render; only redraw when the samples change.
const ProjectResourceCharts = memo(ProjectResourceChartsBase);

/** Owns its own live samples (every ~15 s) so they re-render this card, not the page.
 *  The charts get `history`, which only changes when a 5-minute bucket closes. */
function ResourceUsageCard({ projectId }: { projectId: number }) {
  const { on, off } = useSocket();
  const [history, setHistory] = useState<ProjectResourceData | null>(null);
  const [latest, setLatest] = useState<ProjectResourceData["latest"]>(null);
  const [loadState, setLoadState] = useState<"collecting" | "ready" | "failed">("collecting");
  const [now, setNow] = useState(Date.now);
  const stale = latest ? sampleIsStale(latest.sampledAt, now) : false;
  const sampleMessage = loadState === "collecting" ? "Collecting samples…" : loadState === "failed" ? "Samples unavailable" : "No samples yet";

  // Latest cpu/mem/net numbers arrive live over WS the instant the sampler writes
  // them (see project:resource-sample) — no more independent client poll timer
  // desynced from the sampler's own 15s interval. History is 5-minute-bucketed
  // server-side, so it's re-fetched only when a live sample crosses into a new
  // bucket (i.e. the previous bucket just became final), not on a fixed clock.
  useEffect(() => {
    if (!Number.isInteger(projectId) || projectId <= 0) return;
    setLoadState("collecting");
    setHistory(null);
    setLatest(null);
    let cancelled = false;
    let lastBucket: number | null = null;
    const refetch = () => {
      void api.getProjectResources(projectId, 24).then((data) => {
        if (!cancelled) {
          setHistory(data);
          setLatest((previous) => previous && (!data.latest || Date.parse(previous.sampledAt) > Date.parse(data.latest.sampledAt)) ? previous : data.latest);
          setLoadState("ready");
        }
      }).catch(() => { if (!cancelled) setLoadState("failed"); });
    };
    refetch();

    const handler = (event: ProjectResourceSampleEvent) => {
      if (event.projectId !== projectId) return;
      setLatest(event.sample);
      setNow(Date.now());
      if (lastBucket === null) refetch();
      const bucket = Math.floor(new Date(event.sample.sampledAt).getTime() / (5 * 60_000));
      if (lastBucket !== null && bucket !== lastBucket) refetch();
      lastBucket = bucket;
    };
    on<ProjectResourceSampleEvent>("project:resource-sample", handler);
    const clock = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(clock);
      off<ProjectResourceSampleEvent>("project:resource-sample", handler);
    };
  }, [projectId, on, off]);

  return (
    <ExpandableCard
      icon={<Activity size={13} />}
      title="Resource usage"
      storageKey="project.resources"
      defaultOpen
      summary={(
        <span className="mono" style={{ fontSize: 12 }}>
          {latest
            ? `${stale ? "Last sample · " : ""}CPU ${latest.cpuPercent.toFixed(1)}% · Memory ${formatMemory(latest.memUsedMb)}`
            : sampleMessage}
        </span>
      )}
    >
      {!latest ? <Hint role="status">{sampleMessage}</Hint> : <div className={styles.detailGrid} style={{ marginBottom: 12 }}>
        <DetailRow label={stale ? "Last sample (stale)" : "Sampled"} value={<TimeAgo ts={latest.sampledAt} />} />
        {loadState === "failed" && <DetailRow label="History" value="Could not load project history" />}
        <DetailRow label="CPU" value={`${latest.cpuPercent.toFixed(1)}%`} />
        <DetailRow label="Memory used" value={formatMemory(latest.memUsedMb)} />
        <DetailRow label="Share of Docker host memory" value={latest.memHostPercent == null ? "Unavailable" : `${latest.memHostPercent.toFixed(1)}%`} />
        <DetailRow label="Configured memory limits"
          value={latest.memConfiguredUsedMb != null && latest.memConfiguredLimitMb != null
            ? `${formatMemory(latest.memConfiguredUsedMb)} of ${formatMemory(latest.memConfiguredLimitMb)}${latest.memLimitScope === "some" ? " (limited containers only)" : ""}`
            : latest.memLimitScope === "none" ? "No running containers have a configured limit" : "Unavailable"} />
      </div>}
      {history && <ProjectResourceCharts resources={history} chartHeight={180} />}
    </ExpandableCard>
  );
}


function statusPillClass(status: ProjectStatusKind, styles: Record<string, string>): string {
  if (status === "ready") return styles.statusReady;
  if (status === "down") return styles.statusDown;
  if (status === "problem") return styles.statusProblem;
  if (status === "paused") return styles.statusPaused;
  return styles.statusNotDeployed;
}

function containerStateClass(state: string): string {
  const s = state.toLowerCase();
  if (s === "running") return styles.dockerStateRunning;
  if (s === "exited" || s === "dead" || s === "created") return styles.dockerStateStopped;
  if (s === "paused") return styles.dockerStatePaused;
  return styles.dockerStateUnknown;
}

function DockerContainerRow({
  container,
  onOpenShell,
  onOpenLogs,
  onRedeploy,
  redeploying,
  redeployDisabled,
  onDropVolumes,
  droppingVolumes,
  dropVolumesDisabled,
}: {
  container: ContainerInfo;
  onOpenShell: (container: ContainerInfo) => void;
  onOpenLogs: (container: ContainerInfo) => void;
  /** Only passed when the stack has more than one container — redeploying/dropping
   *  volumes for "a single container" is meaningless (equivalent to the whole-stack
   *  actions already available) when there's just one. */
  onRedeploy?: (container: ContainerInfo) => void;
  redeploying: boolean;
  redeployDisabled: boolean;
  onDropVolumes?: (container: ContainerInfo) => void;
  droppingVolumes: boolean;
  dropVolumesDisabled: boolean;
}) {
  const name = container.service ?? container.name;
  return (
    <div className={styles.dockerContainerRow}>
      <span className={styles.dockerContainerName}>
        <span className={cn(styles.dockerStateDot, containerStateClass(container.state))} />
        <span className="mono">{name}</span>
        {container.healthCheckIgnored && (
          <span className="muted-text" style={{ fontSize: 10 }} title="Excluded from project health status by com.stackport.health.ignore=true">
            helper
          </span>
        )}
      </span>
      <span className="mono">{container.state}</span>
      <span className="path-text">{container.status}</span>
      <span className="mono path-text">{container.ports || "-"}</span>
      <span className={styles.dockerContainerActions}>
        {onRedeploy && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => onRedeploy(container)}
            disabled={redeployDisabled}
            title={`Redeploy ${name} (rebuild + restart just this container)`}
            aria-label={`Redeploy ${name}`}
          >
            {redeploying ? <Loader size={12} className="spin" /> : <RefreshCw size={12} />}
          </Button>
        )}
        {onDropVolumes && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => onDropVolumes(container)}
            disabled={dropVolumesDisabled}
            title={`Drop volumes for ${name} (deletes its persisted data)`}
            aria-label={`Drop volumes for ${name}`}
          >
            {droppingVolumes ? <Loader size={12} className="spin" /> : <Trash2 size={12} />}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={() => onOpenShell(container)}
          disabled={container.state !== "running"}
          title={container.state === "running" ? `Open shell in ${container.name}` : "Container must be running to open a shell"}
          aria-label={`Open shell in ${container.name}`}
        >
          <SquareTerminal size={12} />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={() => onOpenLogs(container)}
          title={`Live logs for ${container.name}`}
          aria-label={`Live logs for ${container.name}`}
        >
          <Radio size={12} />
        </Button>
      </span>
    </div>
  );
}


/** The project page's sections, each at /projects/:id/:tab. */
const PROJECT_TABS = [
  { id: "overview", label: "Overview" },
  { id: "deploys", label: "Deployments" },
  { id: "environment", label: "Environment" },
  { id: "domains", label: "HTTP hostnames" },
  { id: "tcp", label: "Public TCP" },
  { id: "settings", label: "Settings" },
] as const;
type ProjectTab = (typeof PROJECT_TABS)[number]["id"];

export default function ProjectDetails() {
  const telemetry = useLocalTelemetry();
  const { id, tab: tabParam } = useParams();
  const tab = PROJECT_TABS.some((t) => t.id === tabParam) ? (tabParam as ProjectTab) : "overview";
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { refreshSystem, startProjectAction, redeployProjectContainer, dropProjectServiceVolumes } = useSystemActions();
  const deployWithPreview = useDeployWithPreview();
  const discardUnsaved = useDiscardUnsavedChanges();
  const projectId = Number(id);
  const projectValid = Number.isInteger(projectId) && projectId > 0;
  // Server data lives in the query cache (useProjectData.ts); socket events and the
  // action tracker keep it current, so this page holds only UI state.
  const { project, isLoading: loading, error: projectError, setProject } = useProjectQuery(projectId);
  const allInstances = useSystemSelector((snap) => snap.instances);
  const siblings = useMemo(() => (allInstances ?? []).filter((item) => !!project && item.projectId === project.projectId)
    .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.instanceName.localeCompare(b.instanceName)), [allInstances, project?.projectId]);
  const error = projectError ? (projectError instanceof ApiError ? projectError.message : projectError.message || "Failed to load project") : "";
  const [domains, setDomains] = useProjectDomains(projectId, projectValid);
  const repoAction = useProjectRepoAction(projectId, projectValid);
  const runningAction = repoAction.running;
  const repoKind = repoAction.running?.kind ?? null;
  const runningService = typeof repoAction.running?.meta?.["service"] === "string" ? repoAction.running.meta["service"] as string : null;

  // Live system data arrives every few seconds. Each selector below picks only what
  // this page renders, so the page re-renders when that slice changes, not on every push.
  const systemLoaded = useSystemSelector((snap) => snap.system !== null);
  const docker = useSystemSelector((snap) => {
    const data = snap.system?.docker;
    if (!data) return null;
    const stack = data.available && project ? findProjectStack(project, data.stacks) : null;
    return {
      available: data.available,
      reason: data.reason ?? null,
      // Per-container CPU/RAM stats change on every push and aren't shown here.
      stack: stack ? { ...stack, containers: stack.containers.map((c) => ({ ...c, stats: null })) } : null,
    };
  }, jsonEqual);
  // What the build/deploy slot is doing comes from the running action itself, so it is
  // right after a reload or when the action was started elsewhere.
  const [pickedBranch, setPickedBranch] = useState<{ projectId: number; branch: string } | null>(null);
  const [cancelRequested, setCancelRequested] = useState<string | null>(null);
  const redeployingService = repoKind === "redeploy-service" ? runningService : null;
  const droppingVolumesService = repoKind === "drop-volumes" ? runningService : null;
  const [togglingProject, setTogglingProject] = useState(false);
  const stoppingProject = repoKind === "stop";
  const purgingProject = repoKind === "stop-purge";
  const [uploadingLocal, setUploadingFiles] = useState(false);
  const uploadingFiles = uploadingLocal || repoKind === "upload";
  const [reuploadOpen, setReuploadOpen] = useState(false);
  const [reuploadComposeFile, setReuploadComposeFile] = useState<File | null>(null);
  const [reuploadSupportFiles, setReuploadSupportFiles] = useState<{ file: File | null; path: string }[]>([]);
  const [logsService, setLogsService] = useState("");
  const [logsTail, setLogsTail] = useState(100);
  const [logsOutput, setLogsOutput] = useState<string | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [shellContainer, setShellContainer] = useState<ContainerInfo | null>(null);
  const [logStreamContainer, setLogStreamContainer] = useState<ContainerInfo | null>(null);
  const [deletingProject, setDeletingProject] = useState(false);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const last = repoAction.last;
  const finishedAction: FinishedAction | null = last ? {
    kind: last.kind, ok: last.ok, at: last.completedAt, cancelled: last.meta?.["cancelledByUser"] === true,
  } : null;
  const branches = project?.branches ?? [];
  const [branchRequest, setBranchRequest] = useState<{ projectId: number; loading: boolean; error: string } | null>(null);
  const currentBranchRequest = branchRequest?.projectId === projectId ? branchRequest : null;
  const loadingBranches = currentBranchRequest?.loading ?? false;
  const branchError = currentBranchRequest?.error ?? "";
  const branchTimestamp = project?.branchesFetchedAt ? formatShortDateTime(project.branchesFetchedAt, "") : "";
  const branchRefreshTitle = branchTimestamp ? `Last successful refresh ${branchTimestamp}` : "Branches have not been fetched yet";
  const [deploys, , loadingDeploys] = useProjectDeploys(projectId, projectValid);
  const [revisions] = useProjectRevisions(projectId, projectValid);
  const [rollingBack, setRollingBack] = useState(false);


  async function loadBranches(refresh = true) {
    if (!project?.githubRepo || loadingBranches) return;
    const id = project.id;
    setBranchRequest({ projectId: id, loading: true, error: "" });
    let error = "";
    try {
      const data = await api.getProjectBranches(id, refresh);
      setProject(current => current && { ...current, branches: data.branches, branchesFetchedAt: data.fetchedAt });
    } catch (err) {
      error = err instanceof ApiError ? err.message : "Failed to load branches";
    } finally {
      setBranchRequest(current => current?.projectId === id ? { projectId: id, loading: false, error } : current);
    }
  }

  async function handleRollback(target?: ProjectDeploymentRevision) {
    if (!project || repoBusy || project.paused) return;
    const ok = await confirm({
      title: target?.commitSha ? `Restore revision ${target.commitSha.slice(0, 7)}?` : "Roll back to the previous deployment?",
      description: target
        ? "Checks out this revision's exact commit and compose file, then redeploys from it. The current deployment stays recorded in history."
        : "Checks out the newest earlier revision you haven't already rolled back from, with its exact commit and compose file, then redeploys from it. The current deployment stays recorded in history.",
      confirmLabel: "Roll back",
      destructive: true,
      body: (
        <RevisionPreview
          direction="rollback"
          queryKey={["project", project.id, "rollback-preview", target?.id ?? "default"]}
          load={() => api.getRollbackPreview(project.id, target?.id)}
        />
      ),
    });
    if (!ok) return;
    setRollingBack(true);
    try {
      // The action toast reports the outcome; revisions refetch when it ends.
      await startProjectAction(project.id, "rollback", target ? { deploymentId: target.id } : undefined);
      refreshSystem();
    } finally {
      setRollingBack(false);
    }
  }

  async function runProjectCommand(action: "pull" | "compose" | "recreate" | "force-rebuild", opts?: { branch?: string }) {
    if (!project) return;
    await startProjectAction(project.id, action, opts);
  }

  async function redeployService(service: string) {
    if (!project) return;
    await redeployProjectContainer(project.id, service);
  }

  async function dropServiceVolumes(service: string) {
    if (!project) return;
    const ok = await confirm({
      title: `Drop volumes for ${service}?`,
      description: `This stops ${service} and permanently deletes every volume mounted into it — any data it persisted (e.g. a database's contents) is gone. This cannot be undone.`,
      confirmLabel: "Drop Volumes",
      destructive: true,
      requireText: service,
    });
    if (!ok) return;
    await dropProjectServiceVolumes(project.id, service);
  }

  async function runReupload() {
    if (!project || !reuploadComposeFile) return;
    setUploadingFiles(true);
    try {
      const supportFiles = reuploadSupportFiles
        .filter((f): f is { file: File; path: string } => f.file !== null && f.path.trim().length > 0)
        .map((f) => ({ file: f.file, path: f.path.trim() }));
      const started = await api.uploadProjectCompose(project.id, reuploadComposeFile, supportFiles);
      if (!started.started) {
        notify.error(new Error(started.error ?? "An action is already running"), "Failed to start upload");
        return;
      }
      // The action toast reports the outcome; the dialog closes once it succeeded.
      const final = started.action ? await waitForActionResult(started.action.id) : null;
      if (final?.ok) {
        setReuploadOpen(false);
        setReuploadComposeFile(null);
        setReuploadSupportFiles([]);
      }
    } finally {
      setUploadingFiles(false);
    }
  }

  function addReuploadSupportFile() {
    setReuploadSupportFiles((files) => [...files, { file: null, path: "" }]);
  }

  function updateReuploadSupportFile(index: number, patch: Partial<{ file: File | null; path: string }>) {
    setReuploadSupportFiles((files) => files.map((f, i) => (i === index ? { ...f, ...patch } : f)));
  }

  function removeReuploadSupportFile(index: number) {
    setReuploadSupportFiles((files) => files.filter((_, i) => i !== index));
  }

  async function cancelCurrentAction(actionId: string) {
    if (!project || cancelRequested === actionId) return;
    setCancelRequested(actionId);
    try {
      const result = await api.cancelProjectAction(project.id, actionId);
      if (!result.ok) throw new Error("The operation could not be interrupted at this stage.");
    } catch (error) {
      setCancelRequested(null);
      notify.error(error, "Could not cancel the operation");
    }
  }

  async function triggerHealthCheck() {
    if (!project) return;
    setCheckingHealth(true);
    try {
      const updated = await api.checkProject(project.id);
      setProject(updated);
    } catch (err) {
      notify.error(err, "Health check failed");
    } finally {
      setCheckingHealth(false);
    }
  }

  async function toggleProjectPaused() {
    if (!project) return;
    if (!project.paused && !(await confirm({
      title: `Pause ${project.name}?`,
      description: "Suspends automatic deploys, health checks, and HTTP routing. Existing containers keep running.",
      confirmLabel: "Pause project",
    }))) return;
    const toastId = notify.loading(project.paused ? `Resuming ${project.name}...` : `Pausing ${project.name}...`);
    setTogglingProject(true);
    try {
      const updated = project.paused
        ? await api.resumeProject(project.id)
        : await api.pauseProject(project.id);
      setProject(updated);
      notify.success(project.paused ? `${project.name} resumed.` : `${project.name} paused.`, { id: toastId });
      refreshSystem();
    } catch (err) {
      notify.error(err, project.paused ? `Failed to resume ${project.name}` : `Failed to pause ${project.name}`, { id: toastId });
    } finally {
      setTogglingProject(false);
    }
  }

  async function stopCurrentProject() {
    if (!project) return;
    const ok = await confirm({
      title: `Stop ${project.name}?`,
      description: "Stops and removes the project's Compose containers. Named volumes and their data stay on this host.",
      confirmLabel: "Stop",
      destructive: true,
    });
    if (!ok) return;
    await startProjectAction(project.id, "stop");
  }

  async function fetchDockerLogs() {
    if (!project) return;
    setLogsLoading(true);
    try {
      const result = await api.getProjectLogs(project.id, logsTail, logsService || undefined);
      setLogsOutput(result.output || "(no output)");
    } catch (err) {
      setLogsOutput(`Error: ${err instanceof ApiError ? err.message : "Failed to fetch logs"}`);
    } finally {
      setLogsLoading(false);
    }
  }

  async function stopAndPurgeCurrentProject() {
    if (!project) return;
    const ok = await confirm({
      title: `Delete all data for ${project.name}?`,
      description: "Stops the workload and removes the Compose containers and their non-external volumes. Data in those volumes is permanently deleted.",
      confirmLabel: "Delete data",
      destructive: true,
      requireText: project.name,
    });
    if (!ok) return;
    await startProjectAction(project.id, "stop-purge");
  }

  async function deleteCurrentProject() {
    if (!project) return;
    const ok = await confirm({
      title: project.isPrimary ? `Delete ${project.projectName} and all its instances?` : `Delete instance ${project.instanceName}?`,
      description: project.isPrimary
        ? `Removes the project and ${siblings.length > 1 ? `its ${siblings.length} instances` : "its primary instance"}: settings, environment files, routes, and history leave Stackport. Use Stop workload first to take down the containers. The checkouts and volume data stay on this host.`
        : "Permanently deletes this instance: it stops and removes the containers, the checkout, routes, environment files, and history. The project and its other instances are not affected. This cannot be undone.",
      confirmLabel: "Delete",
      destructive: true,
      requireText: project.name,
    });
    if (!ok) return;
    const projectName = project.name;
    const toastId = notify.loading(`Deleting ${projectName}...`);
    setDeletingProject(true);
    try {
      if (project.isPrimary) await api.deleteProject(project.projectId);
      else await api.deleteInstance(project.id);
      notify.success(`${projectName} deleted.`, { id: toastId });
      discardUnsaved();
      navigate(project.isPrimary ? "/projects" : `/projects/${project.projectId}/instances`);
    } catch (err) {
      notify.error(err, `Failed to delete ${projectName}`, { id: toastId });
      setDeletingProject(false);
    }
  }




  useEffect(() => {
    if (!project) return;
    // Branch list is cached server-side (refreshed by the GitHub poller), so this is
    // normally instant; it only reaches GitHub when nothing has been cached yet.
    if (project.githubRepo && project.branches.length === 0) void loadBranches(false);
  }, [project?.id]);



  const repoBusy = !!repoAction.running || uploadingLocal || rollingBack || deletingProject;
  const checkoutBranch = pickedBranch?.projectId === projectId ? pickedBranch.branch || undefined : undefined;
  const selectedBranch = checkoutBranch ?? project?.desiredBranch;
  const sourceUnavailable = repoBusy || !!project?.paused || (project?.sourceType === "github" && !project.githubRepo);
  const deployUnavailable = sourceUnavailable || (project?.sourceType === "github" && !selectedBranch);
  const activeRevision = revisions.find((revision) => revision.status === "active");
  const expectedStackName = project ? expectedComposeProjectName(project) : "";
  const dockerStack = docker?.stack ?? null;
  const monitoredContainers = healthMonitoredContainers(dockerStack);
  const ignoredContainerCount = dockerStack?.containers.filter((container) => container.healthCheckIgnored).length ?? 0;
  const dockerRunningCount = monitoredContainers.filter((c) => c.state === "running").length;
  const dockerTotalCount = monitoredContainers.length;
  const dockerAllRunning = dockerTotalCount > 0 && dockerRunningCount === dockerTotalCount;
  const dockerAnyRunning = dockerRunningCount > 0;
  const dockerStackStatusClass = dockerTotalCount === 0 && ignoredContainerCount > 0
    ? styles.statusUnknown
    : dockerAllRunning ? styles.statusUp : dockerAnyRunning ? styles.statusUnknown : styles.statusDown;
  const dockerStackStatus = dockerStack
    ? dockerTotalCount === 0 && ignoredContainerCount > 0
      ? "Helpers only"
      : dockerAllRunning ? "Running" : dockerAnyRunning ? "Partial" : "Stopped"
    : "Not found";
  const dockerPorts = dockerStack?.containers.flatMap((c) => c.ports ? [c.ports] : []) ?? [];
  const observed = project ? telemetry.projects.get(project.id) : undefined;
  const displayStatus: ProjectStatusKind = observed?.displayState ?? "unknown";
  const displayStatusReason = explainProjectStatus(observed);

  if (tabParam === "branches") return <Navigate to={`/projects/${project?.projectId ?? projectId}/instances`} replace />;
  if (tabParam !== undefined && tabParam !== tab) return <Navigate to={`/instances/${projectId}/overview`} replace />;

  return (
    <>
      <main className="main">
        <header className={styles.pageTitle}>
          <h1 className={styles.titleName}>
            <FolderDot size={20} />
            <span>{project?.projectName ?? "Instance"}</span>
            {project && <span className="muted-text mono text-sm">{project.instanceName}{project.isPrimary ? " · primary" : ""}</span>}
          </h1>
          {project && siblings.length > 1 && (
            <div className="min-w-40">
              <label className="sr-only" htmlFor="instance-switcher">Instance</label>
              <AppSelect id="instance-switcher" value={String(project.id)} onValueChange={(next) => navigate(`/instances/${next}/${tab}`)}
                options={siblings.map((item) => ({ value: String(item.id), label: item.isPrimary ? `${item.instanceName} (primary)` : item.instanceName }))} />
            </div>
          )}
          {project && <SectionPicker label="Project sections" sections={PROJECT_TABS.map(({ id, label }) => ({ label, href: `/instances/${project.id}/${id}` }))} />}
          <div className={styles.titleActions}>
            <Link className="btn btn-ghost btn-sm" to={project ? `/projects/${project.projectId}/instances` : "/projects"}>
              <ArrowLeft size={13} />
              {project ? "Project" : "Projects"}
            </Link>
          </div>
        </header>

        {loading ? (
          <div className="empty" style={{ padding: 48 }}>
            <Loader size={22} className="spin" />
          </div>
        ) : error ? (
          <div className="alert alert-error">{error}</div>
        ) : project ? (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <ProjectOrganizationMeta group={project.groupName} classification={project.classification} />
              <Link className="ext-link text-xs" to={`/projects/${project.projectId}/settings#project-organization`}>
                Edit organization
              </Link>
            </div>
            {/* ── Status card ─────────────────────────────────────────── */}
            <div className="card">
              <div className={styles.statusRow}>
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className={cn(styles.statusPill, statusPillClass(displayStatus, styles))}>
                        {projectStatusLabel(displayStatus)}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">{displayStatusReason}</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                {domains.length > 0 ? (
                  <span className={styles.projectAddress}>
                    <a
                      className={cn("mono", styles.domainLink)}
                      href={`${domains[0].useSsl ? "https" : "http"}://${domains[0].domain}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {domains[0].domain}
                    </a>
                    {domains.length > 1 && (
                      <span className="muted-text" style={{ fontSize: 12 }}>+{domains.length - 1} more</span>
                    )}
                  </span>
                ) : (
                  <span className="muted-text" style={{ fontSize: 13 }}>No domain</span>
                )}
                <span className={styles.statusCommit}>
                  <GitCommit size={12} aria-hidden />
                  {activeRevision?.commitSha ? (
                      <>Last deployed <span className="mono">{activeRevision.commitSha.slice(0, 7)}</span>{activeRevision.branch && <span>{activeRevision.branch}</span>}</>
                  ) : activeRevision ? <>Deployed from files <TimeAgo ts={activeRevision.createdAt} /></> : "No recorded deployment"}
                </span>
              </div>

              <ActionResult
                actionId={repoAction.running?.id ?? last?.id ?? null}
                runningLabel={repoKind ? actionLabel(repoKind) : uploadingLocal ? "Upload project files" : null}
                finished={finishedAction}
                latestRevision={activeRevision ?? null}
                cancel={runningAction && isCancelableProjectAction(runningAction.kind) ? {
                  requested: cancelRequested === runningAction.id,
                  run: () => void cancelCurrentAction(runningAction.id),
                } : undefined}
              />

              <section className={styles.deployControls} aria-labelledby="deploy-project-heading">
                <div className={styles.deployHeading}>
                  <h2 id="deploy-project-heading">Deploy project</h2>
                  {project.paused && <span className="muted-text">Resume this project to deploy.</span>}
                </div>
                {project.sourceType === "github" && (
                  <div className={styles.branchField}>
                    <label htmlFor="deploy-branch">Branch to deploy</label>
                    <div className={styles.branchGroup}>
                      <AppSelect
                        id="deploy-branch"
                        value={checkoutBranch ?? ""}
                        onValueChange={(branch) => setPickedBranch({ projectId: project.id, branch })}
                        disabled={repoBusy || project.paused}
                        triggerClassName={styles.branchSelect}
                        placeholder="Select a branch"
                        options={[
                          ...(project.desiredBranch
                            ? [{ value: "", label: project.desiredBranch + " (auto-deploy)" }]
                            : [{ value: "", label: "Select a branch", disabled: true }]),
                          ...branches
                            .filter((branch) => branch.name !== project.desiredBranch)
                            .map((branch) => ({ value: branch.name, label: branch.name })),
                        ]}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        onClick={() => void loadBranches(true)}
                        disabled={loadingBranches || !project.githubRepo}
                        title={branchRefreshTitle}
                        aria-label="Refresh branches"
                        aria-describedby="deploy-branch-refresh-status"
                      >
                        {loadingBranches ? <Loader size={13} className="spin" /> : <RefreshCw size={13} />}
                      </Button>
                    </div>
                    <div id="deploy-branch-refresh-status" className="muted-text wrap-anywhere" role="status">
                      {loadingBranches ? "Refreshing branches…" : branchError ? <>Could not refresh branches. {branchError} <Link className="ext-link" to={`/projects/${project.projectId}/settings`}>Check GitHub access</Link></> : ""}
                    </div>
                  </div>
                )}
                <div className={styles.commandRow}>
                  <Button type="button" onClick={() => void deployWithPreview(project, checkoutBranch)} disabled={deployUnavailable}>
                    {repoKind === "deploy" || repoKind === "compose" ? <Loader size={14} className="spin" /> : <Rocket size={14} />}
                    Deploy
                  </Button>
                  <p>{project.sourceType === "github"
                    ? "Fetches the selected GitHub branch, rebuilds images, and applies the new deployment."
                    : "Builds from the uploaded files and starts or replaces the project's containers."}</p>
                </div>

                <details className={styles.advancedActions}>
                  <summary>Source and build options</summary>
                  <div className={styles.commandList}>
                    {project.sourceType === "github" && (
                      <div className={styles.commandRow}>
                        <Button type="button" variant="outline" onClick={() => void runProjectCommand("pull", checkoutBranch ? { branch: checkoutBranch } : undefined)}
                          disabled={deployUnavailable}>Fetch source only</Button>
                        <p>Updates the checkout of the selected branch. Running containers stay as they are.</p>
                      </div>
                    )}
                    {project.sourceType === "upload" ? (
                      <div className={styles.commandRow}>
                        <Button type="button" variant="outline" aria-expanded={reuploadOpen}
                          onClick={() => setReuploadOpen((open) => !open)} disabled={sourceUnavailable}>
                          <Upload size={13} /> Replace source files
                        </Button>
                        <p>Upload a replacement set of project files to deploy.</p>
                      </div>
                    ) : (
                      <div className={styles.commandRow}>
                        <Button type="button" variant="outline" onClick={() => void runProjectCommand("compose")} disabled={sourceUnavailable}>
                          Rebuild current checkout
                        </Button>
                        <p>Builds from the code already on this host and updates the containers.</p>
                      </div>
                    )}
                    <div className={styles.commandRow}>
                      <Button type="button" variant="outline" onClick={() => void runProjectCommand("recreate")} disabled={sourceUnavailable}>
                        Rebuild and recreate containers
                      </Button>
                      <p>Builds from the current source and replaces every container even when its configuration is unchanged.</p>
                    </div>
                    <div className={styles.commandRow}>
                      <Button type="button" variant="outline" onClick={() => void runProjectCommand("force-rebuild")} disabled={sourceUnavailable}>
                        Rebuild without cache
                      </Button>
                      <p>Builds the current source with an empty build cache, then replaces every container.</p>
                    </div>
                  </div>
                {reuploadOpen && project.sourceType === "upload" && (
                  <div className={styles.commitInfo} style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
                    <div className="field field-wide">
                      <label htmlFor="replacement-compose"><FileText size={12} />Compose file</label>
                      <input
                        type="file"
                        id="replacement-compose"
                        accept=".yml,.yaml"
                        disabled={uploadingFiles}
                        onChange={(e) => setReuploadComposeFile(e.target.files?.[0] ?? null)}
                      />
                    </div>
                    <div className="field field-wide">
                      <label>Support files <span className="hint mono">(re-upload replaces the whole directory — include every file this project needs, not just the ones that changed)</span></label>
                      {reuploadSupportFiles.map((supportFile, index) => (
                        <div key={index} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 6 }}>
                          <input
                            type="file"
                            disabled={uploadingFiles}
                            onChange={(e) => updateReuploadSupportFile(index, { file: e.target.files?.[0] ?? null })}
                          />
                          <input
                            type="text"
                            placeholder="relative path, e.g. nginx/nginx.conf"
                            value={supportFile.path}
                            disabled={uploadingFiles}
                            onChange={(e) => updateReuploadSupportFile(index, { path: e.target.value })}
                          />
                          <button type="button" className="btn-icon" onClick={() => removeReuploadSupportFile(index)} disabled={uploadingFiles} aria-label="Remove file">
                            <X size={14} />
                          </button>
                        </div>
                      ))}
                      <button type="button" className="btn btn-ghost btn-sm" onClick={addReuploadSupportFile} disabled={uploadingFiles}>
                        <Plus size={13} />
                        Add support file
                      </button>
                    </div>
                    <div className="wizard-actions">
                      <button type="button" className="btn btn-ghost" onClick={() => setReuploadOpen(false)} disabled={uploadingFiles}>Cancel</button>
                      <button type="button" className="btn btn-primary" onClick={() => void runReupload()} disabled={uploadingFiles || !reuploadComposeFile}>
                        {uploadingFiles ? <Loader size={14} className="spin" /> : <Upload size={14} />}
                        Upload &amp; deploy
                      </button>
                    </div>
                  </div>
                )}
                </details>
              </section>

              <div className={styles.runtimeControls} role="group" aria-label="Workload controls">
                <span className={styles.runtimeStatus}>Workload <strong>{docker?.available ? dockerStackStatus : "Docker status unavailable"}</strong></span>
                <div className={styles.runtimeActions}>
                  <Button type="button" variant="outline" onClick={() => void stopCurrentProject()} disabled={repoBusy || !dockerStack || !docker?.available}>
                    {stoppingProject ? <Loader size={13} className="spin" /> : <Square size={13} />} Stop workload
                  </Button>
                  <Button type="button" variant="outline" onClick={() => void toggleProjectPaused()} disabled={togglingProject || repoBusy}
                    title="Controls public routing, automatic deploys, and health checks">
                    {togglingProject ? <Loader size={13} className="spin" /> : project.paused ? <Play size={13} /> : <Pause size={13} />}
                    {project.paused ? "Resume project" : "Pause project"}
                  </Button>
                  {project.healthCheckIntervalS > 0 && (
                    <Button type="button" variant="outline" onClick={() => void triggerHealthCheck()} disabled={checkingHealth || repoBusy || project.paused}
                      title={project.lastCheckedAt ? `Last checked ${formatTimeAgo(project.lastCheckedAt)}` : "Run health check now"}>
                      {checkingHealth ? <Loader size={13} className="spin" /> : <Activity size={13} />} Check health
                    </Button>
                  )}
                </div>
              </div>
              <PolicyViolations projectId={project.id} />
            </div>

            <div className={styles.projectTabs}>
              <Tabs value={tab} onValueChange={(next) => navigate(`/instances/${project.id}/${next}`)}>
                <TabsList variant="line" aria-label="Project sections">
                  {PROJECT_TABS.map(({ id, label }) => <TabsTrigger key={id} value={id}>{label}</TabsTrigger>)}
                </TabsList>
              </Tabs>
            </div>

            {tab === "overview" && (
              <>
              {/* ── Docker expandable card ───────────────────────────────── */}
              <ExpandableCard
                icon={<Box size={13} />}
                title="Docker"
                storageKey="project.docker"
                summary={
                  !systemLoaded ? (
                    <Loader size={11} className="spin" />
                  ) : !docker?.available ? (
                    <span style={{ color: "var(--danger)", fontSize: 12 }}>Unavailable</span>
                  ) : (
                    <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <span className={cn(styles.statusPill, dockerStackStatusClass)} style={{ fontSize: 11 }}>
                        {dockerStackStatus}
                      </span>
                      {dockerStack && (
                        <span className="mono" style={{ fontSize: 12, color: "var(--dim)" }}>
                          {dockerRunningCount}/{dockerTotalCount}
                          {ignoredContainerCount > 0 && ` +${ignoredContainerCount} helper${ignoredContainerCount === 1 ? "" : "s"}`}
                        </span>
                      )}
                      {dockerPorts.length > 0 && (
                        <span className="mono path-text" style={{ fontSize: 11, color: "var(--dim)" }}>
                          {dockerPorts.join(", ")}
                        </span>
                      )}
                    </span>
                  )
                }
              >
                {!docker?.available ? (
                  <ServiceError service="Docker" reason={docker?.reason} />
                ) : dockerStack ? (
                  <>
                    <div className={styles.dockerContainerList} style={{ marginTop: 0 }}>
                      <div className={styles.dockerContainerHeader}>
                        <span>Service</span>
                        <span>State</span>
                        <span>Status</span>
                        <span>Ports</span>
                        <span>Actions</span>
                      </div>
                      {dockerStack.containers.length === 0 ? (
                        <div className={styles.dockerContainerEmpty}>No containers found for this stack.</div>
                      ) : dockerStack.containers.map((container) => (
                        <DockerContainerRow
                          key={container.id}
                          container={container}
                          onOpenShell={setShellContainer}
                          onOpenLogs={setLogStreamContainer}
                          onRedeploy={dockerStack.containers.length > 1 ? (c) => void redeployService(c.service ?? c.name) : undefined}
                          redeploying={redeployingService === (container.service ?? container.name)}
                          redeployDisabled={repoBusy || project.paused}
                          onDropVolumes={dockerStack.containers.length > 1 ? (c) => void dropServiceVolumes(c.service ?? c.name) : undefined}
                          droppingVolumes={droppingVolumesService === (container.service ?? container.name)}
                          dropVolumesDisabled={repoBusy}
                        />
                      ))}
                    </div>
                    <div className={styles.logsSection}>
                      <div className={styles.logsToolbar}>
                        <AppSelect
                          value={logsService}
                          onValueChange={setLogsService}
                          options={[
                            { value: "", label: "All services" },
                            ...dockerStack.containers
                              .map((c) => c.service ?? c.name)
                              .filter((s, i, arr) => arr.indexOf(s) === i)
                              .map((s) => ({ value: s, label: s })),
                          ]}
                        />
                        <AppSelect
                          value={String(logsTail)}
                          onValueChange={(v) => setLogsTail(Number(v))}
                          options={[
                            { value: "50", label: "50 lines" },
                            { value: "100", label: "100 lines" },
                            { value: "200", label: "200 lines" },
                            { value: "500", label: "500 lines" },
                          ]}
                        />
                        <Button type="button" variant="outline" size="sm" onClick={() => void fetchDockerLogs()} disabled={logsLoading}>
                          {logsLoading ? <Loader size={13} className="spin" /> : <ScrollText size={13} />}
                          Logs
                        </Button>
                        {logsOutput !== null && (
                          <Button type="button" variant="ghost" size="sm" onClick={() => setLogsOutput(null)}>
                            <X size={13} />
                            Clear
                          </Button>
                        )}
                      </div>
                      {logsOutput !== null && (
                        <pre className="output-block" style={{ maxHeight: 480, overflowY: "auto" }}>
                          {parseAnsi(logsOutput)}
                        </pre>
                      )}
                    </div>
                  </>
                ) : (
                  <div className={styles.dockerContainerEmpty}>
                    No stack found for <span className="mono">{expectedStackName}</span>
                  </div>
                )}
              </ExpandableCard>

              <ResourceUsageCard projectId={project.id} />
              </>
            )}

            {tab === "deploys" && (
              <>
              <nav aria-label="Deployment sections" className="form-actions mb-3">
                <Button asChild variant="outline"><Link to={`/instances/${project.id}/environment`}><KeyRound size={13} />Review environment</Link></Button>
              </nav>
              {project.sourceType === "github" && project.githubRepo && (
                <section className="card grid gap-2" aria-label="Automatic deployment source">
                  <Hint className="wrap-anywhere">{projectTriggerLabel(project)}{project.paused ? " · Project paused" : ""}</Hint>
                  <div className="form-actions">
                    <Button asChild size="sm" variant="outline"><Link to={sourceControlPath("triggers", project.id)}>Deploy trigger settings</Link></Button>
                    <Button asChild size="sm" variant="outline"><Link to={sourceControlPath("deliveries", project.id)}>GitHub deliveries</Link></Button>
                  </div>
                </section>
              )}
              <>
              {project.githubRepo && (
                <ExpandableCard
                  icon={<GitBranch size={13} />}
                  title="Repository and branches"
                  storageKey="project.github"
                  defaultOpen
                  summary={(
                    <span className="mono" style={{ fontSize: 12 }}>
                      {project.githubRepo}
                      {project.desiredBranch && ` · ${project.desiredBranch}`}
                      {project.lastCommitSha && ` @ ${project.lastCommitSha.slice(0, 7)}`}
                    </span>
                  )}
                  actions={<>
                    <Button type="button" variant="ghost" size="xs" onClick={() => void loadBranches(true)}
                      disabled={loadingBranches} title={branchRefreshTitle} aria-describedby="project-branch-refresh-status">
                      {loadingBranches ? <Loader size={12} className="spin" /> : <RefreshCw size={12} />}
                      Refresh branches
                    </Button>
                    <span className="sr-only" id="project-branch-refresh-status" role="status">
                      {loadingBranches ? "Refreshing branches…" : branchError ? `Could not refresh branches. ${branchError}` : branchRefreshTitle}
                    </span>
                  </>}
                >

                  <p className="muted-text mb-3">
                    {loadingBranches ? "Refreshing branches…" : branchRefreshTitle}
                  </p>
                  {branchError && <div role="alert" className="alert alert-error">Could not refresh branches. {branchError}</div>}
                  <div className={styles.detailGrid}>
                    <DetailRow label="Repository" value={<a className="ext-link mono" href={`https://github.com/${project.githubRepo}`} target="_blank" rel="noopener noreferrer">{project.githubRepo} <ExternalLink size={10} /></a>} />
                    <DetailRow label="Auto-deploy branch" value={project.desiredBranch ? <span className="mono">{project.desiredBranch}</span> : <span className="muted-text">Off</span>} />
                    {project.lastCommitSha && (
                      <>
                        <DetailRow label="Last commit" value={<span className="mono" style={{ fontSize: "0.82em" }}>{project.lastCommitSha.slice(0, 7)}</span>} />
                        {project.lastCommitMessage && <DetailRow label="Message" value={<span style={{ fontSize: "0.88em" }}>{project.lastCommitMessage}</span>} />}
                        {project.lastCommitAuthor && <DetailRow label="Author" value={<span className="mono">{project.lastCommitAuthor}</span>} />}
                        {project.lastCommitAt && <DetailRow label="Committed" value={<span className="mono">{formatShortDateTime(project.lastCommitAt, "—")}</span>} />}
                      </>
                    )}
                  </div>

                  {branches.length > 0 && (
                    <div className={styles.historyBlock}>
                      <div className={styles.historyHeading}>
                        Branches ({branches.length})
                      </div>
                      <ul className={styles.historyList}>
                        {branches.map((b) => (
                          <li key={b.name}>
                            <span className={cn("mono", styles.branchName, b.name === project.desiredBranch && styles.branchAuto)}>
                              <GitCommit size={11} />
                              {b.name}
                            </span>
                            {b.name === project.desiredBranch && <span className={styles.branchAutoTag}>auto-deploy</span>}
                            <span className={styles.historyMessage} title={b.commitMessage ?? undefined}>{b.commitMessage ?? ""}</span>
                            {b.commitAuthor && <span className={styles.historyMeta}>{b.commitAuthor}</span>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                </ExpandableCard>
              )}

              <DeploymentsCard
                deploys={deploys}
                revisions={revisions}
                loading={loadingDeploys}
                rollingBack={rollingBack || repoKind === "rollback"}
                disabled={repoBusy || project.paused}
                onRollback={(target) => void handleRollback(target)}
              />

              </>
              </>
            )}

            {tab === "environment" && <EnvironmentSection key={`environment-${project.id}`} project={project} />}
            {tab === "domains" && (
              <DomainsTab key={`domains-${project.id}`} project={project} setProject={setProject} domains={domains} setDomains={setDomains} />
            )}
            {tab === "tcp" && <PublicTcpSection key={`tcp-${project.id}`} project={project} />}

            <SettingsTab
              key={`settings-${project.id}`}
              project={project}
              setProject={setProject}
              domains={domains}
              branches={branches}
              loadingBranches={loadingBranches}
              branchError={branchError}
              loadBranches={loadBranches}
              hidden={tab !== "settings"}
            />
            {tab === "settings" && (
              <>
                <section className={cn("card", styles.dangerZone)} aria-labelledby="project-danger-heading">
                  <h2 id="project-danger-heading">Destructive actions</h2>
                  <div className={styles.commandList}>
                    <div className={styles.commandRow}>
                      <Button type="button" variant="destructive" onClick={() => void stopAndPurgeCurrentProject()}
                        disabled={repoBusy || (project.sourceType === "github" && !project.githubRepo)}>
                        {purgingProject ? <Loader size={13} className="spin" /> : <Trash2 size={13} />} Stop and delete data
                      </Button>
                      <p>Stops the workload and permanently removes data in its non-external Compose volumes.</p>
                    </div>
                    <div className={styles.commandRow}>
                      <Button type="button" variant="outline" className={styles.dangerAction}
                        onClick={() => void deleteCurrentProject()} disabled={repoBusy}>
                        {deletingProject ? <Loader size={13} className="spin" /> : <Trash2 size={13} />} {project.isPrimary ? "Delete project" : `Delete instance ${project.instanceName}`}
                      </Button>
                      <p>{project.isPrimary
                        ? "Removes the project with all its instances: settings, routes, and history leave Stackport."
                        : "Removes only this instance, with its containers, checkout, routes, and history. The project and its other instances stay."}</p>
                    </div>
                  </div>
                </section>
              </>
            )}
          </>
        ) : null}

      </main>
      {shellContainer && (
        <Suspense fallback={null}>
          <ContainerShellDialog container={shellContainer} onClose={() => setShellContainer(null)} />
        </Suspense>
      )}
      {logStreamContainer && (
        <Suspense fallback={null}>
          <ContainerLogDialog container={logStreamContainer} onClose={() => setLogStreamContainer(null)} />
        </Suspense>
      )}
    </>
  );
}
