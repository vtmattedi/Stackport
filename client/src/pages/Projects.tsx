import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  FolderDot,
  GitBranch,
  Loader,
  Plus,
  RefreshCw,
  Settings2,
  Star,
  Upload,
  Search,
} from "lucide-react";
import styles from "./Projects.module.scss";
import { ProjectPicker } from "../components/ProjectPicker";
import { ProjectClassificationFilters } from "../components/ProjectClassificationFields";
import { emptyClassification, matchesClassification } from "../lib/projectClassification";
import { useLocalStorageState } from "../hooks/useLocalStorageState";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { NewProjectWizard } from "../components/project-wizard/NewProjectWizard";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../components/ui/tooltip";
import { api } from "../api/client";
import type { Credential, Project } from "../api/types";
import { useSystem } from "../context/SystemContext";
import { explainProjectStatus, projectStatusLabel, type ProjectStatusKind } from "../lib/projectStatus";
import { useLocalTelemetry } from "../hooks/useLocalTelemetry";
import { projectNeedsAttention } from "../lib/homeStatus";
import { notify } from "../lib/notify";
import { cn } from "../lib/utils";
import { TimeAgo } from "../components/TimeAgo";
import { FirstRun } from "./projects/FirstRun";

const STATUS_PILL_CLASS: Record<ProjectStatusKind, string> = {
  ready: styles.statusReady,
  down: styles.statusDown,
  problem: styles.statusWarn,
  "not-deployed": styles.statusIdle,
  paused: styles.statusWarn,
  unknown: styles.statusIdle,
};

function StatusPill({ status, reason }: { status: ProjectStatusKind; reason: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn(styles.statusPill, STATUS_PILL_CLASS[status])} tabIndex={0}>
          <span className={styles.statusPillDot} />
          {projectStatusLabel(status)}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{reason}</TooltipContent>
    </Tooltip>
  );
}

function githubTokenLabel(project: Project, githubCredentials: Credential[]): string {
  if (project.githubCredentialId) {
    const credential = githubCredentials.find((item) => item.id === project.githubCredentialId);
    return credential ? `GitHub token: ${credential.alias}` : `GitHub token: #${project.githubCredentialId}`;
  }
  const defaultCredential = githubCredentials.find((item) => item.isDefault);
  return defaultCredential ? `GitHub token: ${defaultCredential.alias} (default)` : "No GitHub token selected";
}

export default function Projects() {
  const { projects: projectsData, refreshProjects: refresh, startProjectAction } = useSystem();
  const telemetry = useLocalTelemetry();
  const projects = projectsData ?? [];
  const loading = projectsData === null;
  const [scope, setScope] = useLocalStorageState<string[]>("projects-scope", []);
  const scopeItems = useMemo(() => projects.map(project => ({ value: String(project.id), label: project.name, group: project.groupName })), [projects]);
  const scopeIds = new Set(scope.filter(id => scopeItems.some(item => item.value === id)));
  const [search, setSearch] = useState("");
  const [classificationFilter, setClassificationFilter] = useState(emptyClassification);
  const searchTerm = search.trim().toLowerCase();
  const visibleProjects = projects
    .filter(project => scopeIds.size === 0 || scopeIds.has(String(project.id)))
    .filter(project => matchesClassification(project.classification, classificationFilter))
    .filter(project => !searchTerm
      || project.name.toLowerCase().includes(searchTerm)
      || (project.githubRepo ?? "").toLowerCase().includes(searchTerm)
      || (project.domains ?? []).some(domain => domain.domain.toLowerCase().includes(searchTerm)));
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const githubCredentials = credentials.filter((credential) => credential.type === "github");
  const [togglingFavoriteId, setTogglingFavoriteId] = useState<number | null>(null);
  const [redeployingIds, setRedeployingIds] = useState<ReadonlySet<number>>(new Set());

  /** Row Redeploy: the same action as the project page's Redeploy (or Rebuild for uploads),
   *  tracked by the shared action toast so the list stays usable meanwhile. */
  async function redeployFromList(p: Project) {
    setRedeployingIds((ids) => new Set(ids).add(p.id));
    try {
      await startProjectAction(p.id, p.sourceType === "upload" ? "build" : "deploy");
    } finally {
      setRedeployingIds((ids) => { const next = new Set(ids); next.delete(p.id); return next; });
      refresh();
    }
  }

  async function toggleFavorite(p: Project) {
    setTogglingFavoriteId(p.id);
    try {
      if (p.favorite) await api.unfavoriteProject(p.id);
      else await api.favoriteProject(p.id);
      refresh();
    } catch (err) {
      notify.error(err, p.favorite ? `Failed to unfavorite ${p.name}` : `Failed to favorite ${p.name}`);
    } finally {
      setTogglingFavoriteId(null);
    }
  }

  const [wizard, setWizard] = useState<{ key: number; resume: Project | null } | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => {
    void api.listCredentials().then(setCredentials);
  }, []);

  function openWizard(resume: Project | null = null) {
    setWizard((current) => ({ key: (current?.key ?? 0) + 1, resume }));
  }

  function closeWizard() {
    setWizard(null);
    refresh();
  }

  // `/projects?setup=<id>` reopens the wizard for a project whose setup was left unfinished.
  const setupId = Number(searchParams.get("setup"));
  const setupProject = setupId ? projects.find((project) => project.id === setupId) ?? null : null;
  useEffect(() => {
    if (!setupProject) return;
    openWizard(setupProject);
    setSearchParams((params) => { params.delete("setup"); return params; }, { replace: true });
  }, [setupProject, setSearchParams]);

  // The projects that are down or whose health check fails, named above the list so they are not found by scanning the table.
  const needAttention = telemetry.stale ? [] : visibleProjects.flatMap((project) => {
    const observed = telemetry.projects.get(project.id);
    return observed && projectNeedsAttention(observed) ? [{ project, observed }] : [];
  });

  return (
    <>
      <main className="main">
        <div className="page-title" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}><FolderDot size={20} />Projects</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => openWizard()}>
            <Plus size={14} />
            Add new project
          </button>
        </div>

        {projects.length > 0 && telemetry.stale && <Alert className="mb-4">
          <AlertDescription>{telemetry.query.isPending && telemetry.query.isFetching ? "Collecting project status…" : "Current project status is unavailable."}
            {telemetry.age !== null && ` Last successful snapshot was ${Math.round(telemetry.age)} seconds ago.`}
          </AlertDescription>
        </Alert>}
        {needAttention.length > 0 && (
          <Alert variant="destructive" className="mb-4">
            <AlertTriangle size={14} />
            <AlertTitle>{needAttention.length} {needAttention.length === 1 ? "project needs" : "projects need"} attention</AlertTitle>
            <AlertDescription>
              <span className="flex flex-wrap gap-x-4 gap-y-1">
                {needAttention.map(({ project, observed }) => (
                  <Link key={project.id} to={`/projects/${project.id}`} className="ext-link">{project.name} <span className="text-[var(--dim)]">· {observed.alerts[0]?.message ?? projectStatusLabel(observed.displayState)}</span></Link>
                ))}
              </span>
            </AlertDescription>
          </Alert>
        )}

        <TooltipProvider>
          <div className="card">
            <div className={styles.listToolbar}>
              <label className={styles.searchBox}>
                <Search size={13} />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search by name, repo or domain"
                  aria-label="Search projects"
                />
              </label>
              <ProjectPicker items={scopeItems} selected={scope} onChange={setScope} align="end" />
            </div>
            <ProjectClassificationFilters projects={projects} value={classificationFilter} onChange={setClassificationFilter} />
            {loading ? (
              <div className="empty">Loading...</div>
            ) : visibleProjects.length === 0 ? (
              !projects.length ? <FirstRun onAdd={() => openWizard()} /> : <div className="empty">{searchTerm ? `No projects match "${search.trim()}".` : "No projects in this selection."}</div>
            ) : (
              <div className="table-wrap">
                <table className={styles.projectTable}>
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th>Status</th>
                      <th>Deployed commit</th>
                      <th>Domain</th>
                      <th><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleProjects.map((p) => {
                      const tokenLabel = githubTokenLabel(p, githubCredentials);
                      const observed = telemetry.projects.get(p.id);
                      const pStatus = observed?.displayState ?? "unknown";
                      const pStatusReason = explainProjectStatus(observed);
                      const isGithub = p.sourceType !== "upload" && !!p.githubRepo;
                      const canRebuild = isGithub || p.sourceType === "upload";
                      return (
                        <tr key={p.id}>
                          <td data-label="Project">
                            <div className={styles.nameCell}>
                              <button
                                type="button"
                                className="btn-icon"
                                aria-label={p.favorite ? `Unfavorite ${p.name}` : `Favorite ${p.name}`}
                                disabled={togglingFavoriteId === p.id}
                                onClick={(e) => { e.preventDefault(); e.stopPropagation(); void toggleFavorite(p); }}
                              >
                                <Star
                                  size={14}
                                  fill={p.favorite ? "currentColor" : "none"}
                                  style={p.favorite ? { color: "var(--brand)" } : undefined}
                                />
                              </button>
                              <div className={styles.nameStack}>
                                <Link className={cn("ext-link", styles.projectName)} to={`/projects/${p.id}`}>{p.name}</Link>
                                <span className={styles.subLine}>
                                  {p.githubRepo ? (
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <span className={styles.repo} tabIndex={0} aria-label={`${p.githubRepo}, ${tokenLabel}`}>
                                          <GitBranch size={11} />
                                          <span className="mono">{p.githubRepo}</span>
                                        </span>
                                      </TooltipTrigger>
                                      <TooltipContent side="top">{tokenLabel}</TooltipContent>
                                    </Tooltip>
                                  ) : p.sourceType === "upload" ? (
                                    <span className={styles.repo}><Upload size={11} />Uploaded files</span>
                                  ) : <span>No source set</span>}
                                  {p.groupName && <span>· {p.groupName}</span>}
                                  {p.classification?.purpose && <span>· {p.classification.purpose}</span>}
                                  {p.classification?.environment && <span>· {p.classification.environment}</span>}
                                </span>
                              </div>
                            </div>
                          </td>
                          <td data-label="Status">
                            <StatusPill status={pStatus} reason={pStatusReason} />
                          </td>
                          <td data-label="Deployed">
                            {p.lastCommitSha ? (
                              <div className={styles.commitCell}>
                                <span>
                                  <span className="mono">{p.lastCommitSha.slice(0, 7)}</span>
                                  {p.lastCommitMessage && <span className={styles.commitMessage} title={p.lastCommitMessage}> {p.lastCommitMessage}</span>}
                                </span>
                                {p.lastCommitAt && <span className={styles.subLine}><TimeAgo ts={p.lastCommitAt} />{p.lastCommitAuthor ? ` · ${p.lastCommitAuthor}` : ""}</span>}
                              </div>
                            ) : <span className="muted-text">{p.sourceType === "upload" ? "Uploaded" : "Not deployed yet"}</span>}
                          </td>
                          <td data-label="Domain">
                            {(p.domains?.length ?? 0) > 0 ? (
                              <span className="url-row">
                                <a
                                  className="ext-link mono"
                                  href={`${p.domains![0].useSsl ? "https" : "http"}://${p.domains![0].domain}`}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {p.domains![0].domain}
                                </a>
                                {p.domains!.length > 1 && (
                                  <span className="muted-text" style={{ fontSize: "0.85em" }}>+{p.domains!.length - 1} more</span>
                                )}
                              </span>
                            ) : <span className="muted-text">No domain</span>}
                          </td>
                          <td className={styles.actionsCell}>
                            {(p.importPending || (pStatus === "not-deployed" && (p.domains?.length ?? 0) === 0)) && (
                              <Button type="button" variant="outline" size="xs" onClick={() => openWizard(p)} title="Pick up the setup wizard where it stopped">
                                <Settings2 size={12} />
                                Finish setup
                              </Button>
                            )}
                            {canRebuild && (
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                onClick={() => void redeployFromList(p)}
                                disabled={p.paused || redeployingIds.has(p.id)}
                                title={p.paused ? "Resume the project to deploy it"
                                  : isGithub ? "Pull the checked-out branch, then rebuild and restart"
                                  : "Rebuild and restart from the uploaded files"}
                              >
                                {redeployingIds.has(p.id) ? <Loader size={12} className="spin" /> : <RefreshCw size={12} />}
                                {isGithub ? "Redeploy" : "Rebuild"}
                              </Button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </TooltipProvider>
      </main>

      {wizard && (
        <NewProjectWizard
          key={wizard.key}
          projects={projects}
          credentials={credentials}
          resumeProject={wizard.resume}
          onClose={closeWizard}
        />
      )}
    </>
  );
}
