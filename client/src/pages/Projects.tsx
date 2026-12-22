import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  FolderDot,
  ChevronRight,
  Plus,
  Search,
} from "lucide-react";
import styles from "./Projects.module.scss";
import { ProjectPicker } from "../components/ProjectPicker";
import { AppSelect } from "../components/AppSelect";
import { Field } from "../components/ui/field";
import { OrganizationFilterButton, OrganizationFilterChips } from "../components/OrganizationFilters";
import { deriveOrganization, GROUP_BY_OPTIONS, inventoryOrganization, ORGANIZATION_DIMENSIONS, summarizeOrganization, type GroupBy } from "../lib/projectOrganization";
import { useProjectInventoryView } from "../hooks/useProjectInventoryView";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { NewProjectWizard } from "../components/project-wizard/NewProjectWizard";
import { TooltipProvider } from "../components/ui/tooltip";
import { api } from "../api/client";
import type { Credential, Instance, ProjectView } from "../api/types";
import { useSystem } from "../context/SystemContext";
import { projectStatusLabel } from "../lib/projectStatus";
import { useLocalTelemetry } from "../hooks/useLocalTelemetry";
import { projectNeedsAttention } from "../lib/homeStatus";
import { notify } from "../lib/notify";
import { cn } from "../lib/utils";
import { useDeployWithPreview } from "../components/RevisionPreview";
import { aggregateStatus } from "../lib/projectStatus";
import { toInventoryItem, type ProjectInventoryItem } from "../lib/projectInventory";
import { FirstRun } from "./projects/FirstRun";
import { ProjectInventoryRow } from "./projects/ProjectInventoryRow";
import { BulkOrganizationDialog } from "./projects/BulkOrganizationDialog";

const EMPTY_PROJECTS: ProjectView[] = [];

export default function Projects() {
  const { projects: projectsData, refreshProjects: refresh } = useSystem();
  const deployWithPreview = useDeployWithPreview();
  const telemetry = useLocalTelemetry();
  const projectViews = projectsData ?? EMPTY_PROJECTS;
  const projects = useMemo(() => projectViews.map(toInventoryItem), [projectViews]);
  const loading = projectsData === null;
  const [searchParams, setSearchParams] = useSearchParams();
  const { groupBy, setGroupBy, scope, scopeIds, changeScope, filters, setFilters, clearFilters, collapsed, toggleSection } = useProjectInventoryView();
  const sectionId = useId();
  const scopeItems = useMemo(() => projects.map(project => ({ value: String(project.id), label: project.name, group: project.groupName })), [projects]);
  const filtered = !!(scopeIds.size || filters.query.trim() || filters.tags.kind !== "any"
    || ORGANIZATION_DIMENSIONS.some((dimension) => filters[dimension].kind !== "any"));
  const authorizedInventory = useMemo(() => [...projects].sort((a, b) =>
    Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name) || a.id - b.id).map(inventoryOrganization), [projects]);
  const organization = useMemo(() => deriveOrganization(authorizedInventory, {
    groupBy,
    scope: scopeIds,
    filters,
  }), [authorizedInventory, scopeIds, filters, groupBy]);
  const visibleProjects = organization.items.map(({ project }) => project);
  // A project's signal is its worst instance: one unhealthy instance means the project needs attention.
  const signals = useMemo(() => new Map(projects.map((project) => {
    const observed = project.instances.flatMap((instance) => telemetry.projects.get(instance.id) ?? []);
    return [project.id, {
      state: observed.length < project.instances.length ? "unknown" as const : aggregateStatus(observed.map((item) => item.displayState)),
      needsAttention: observed.some(projectNeedsAttention),
    }] as const;
  })), [projects, telemetry.projects]);

  const [credentials, setCredentials] = useState<Credential[]>([]);
  const githubCredentials = credentials.filter((credential) => credential.type === "github");
  const [togglingFavoriteId, setTogglingFavoriteId] = useState<number | null>(null);
  const [redeployingIds, setRedeployingIds] = useState<ReadonlySet<number>>(new Set());
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [editing, setEditing] = useState(false);
  const selectionTrigger = useRef<HTMLButtonElement>(null);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const visibleIds = new Set(organization.sections.flatMap(({ key, items }) => collapsed.has(key) && groupBy !== "none" ? [] : items.map(({ project }) => project.id)));
  const selectedProjects = projects.filter(({ id }) => selected.has(id));
  const hiddenCount = selectedProjects.filter(({ id }) => !visibleIds.has(id)).length;
  const unavailableCount = selected.size - selectedProjects.length;

  function selectProject(id: number, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id); else next.delete(id);
      return next;
    });
  }

  function endSelection() {
    setEditing(false);
    setSelecting(false);
    setSelected(new Set());
  }

  /** Use the same preview and confirmation as the project details page. */
  async function redeployFromList(p: Instance) {
    setRedeployingIds((ids) => new Set(ids).add(p.id));
    try {
      await deployWithPreview(p);
    } finally {
      setRedeployingIds((ids) => { const next = new Set(ids); next.delete(p.id); return next; });
      refresh();
    }
  }

  async function toggleFavorite(p: ProjectInventoryItem) {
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

  const [wizard, setWizard] = useState<{ key: number; resume: Instance | null } | null>(null);

  useEffect(() => {
    void api.listCredentials().then(setCredentials).catch(() => {});
  }, []);

  function openWizard(resume: Instance | null = null) {
    setWizard((current) => ({ key: (current?.key ?? 0) + 1, resume }));
  }

  function closeWizard() {
    setWizard(null);
    refresh();
  }

  // `/projects?setup=<id>` reopens the wizard for a project whose setup was left unfinished.
  const setupId = Number(searchParams.get("setup"));
  const setupProject = setupId ? projects.flatMap((project) => project.instances).find((instance) => instance.id === setupId) ?? null : null;
  useEffect(() => {
    if (!setupProject) return;
    openWizard(setupProject);
    setSearchParams((params) => {
      const next = new URLSearchParams(params);
      next.delete("setup");
      return next;
    }, { replace: true });
  }, [setupProject, setSearchParams]);

  // The projects that are down or whose health check fails, named above the list so they are not found by scanning the table.
  const needAttention = telemetry.stale ? [] : visibleProjects.flatMap((project) => project.instances.flatMap((instance) => {
    const observed = telemetry.projects.get(instance.id);
    return observed && projectNeedsAttention(observed) ? [{ instance, observed }] : [];
  }));

  function renderProjectRow(project: ProjectInventoryItem) {
    return <ProjectInventoryRow key={project.id} project={project} observed={telemetry.projects}
      groupBy={groupBy} githubCredentials={githubCredentials} favoriteBusy={togglingFavoriteId === project.id} deployBusy={project.primary !== null && redeployingIds.has(project.primary.id)}
      selection={selecting ? { checked: selected.has(project.id), onChange: (checked) => selectProject(project.id, checked) } : undefined}
      onFavorite={(item) => void toggleFavorite(item)} onDeploy={(item) => void redeployFromList(item)} onResume={openWizard} />;
  }

  return (
    <>
      <main className="main main-wide">
        <header className={styles.heading}>
          <div>
            <h1 className="page-title mb-1!"><FolderDot size={20} />Projects</h1>
            {!loading && <p className="muted-text" role="status">{filtered
              ? `${visibleProjects.length} of ${organization.scopedTotal} projects${scope.length ? " in scope" : ""}`
              : `${projects.length} ${projects.length === 1 ? "project" : "projects"}`}</p>}
          </div>
          {projects.length > 0 && <div className="form-actions">
            {!selecting && <Button ref={selectionTrigger} type="button" variant="outline" onClick={() => setSelecting(true)}>Select projects</Button>}
            <Button type="button" onClick={() => openWizard()}><Plus size={14} />Add project</Button>
          </div>}
        </header>

        {projects.length > 0 && telemetry.stale && <Alert className="mb-4">
          <AlertDescription>{telemetry.query.isPending && telemetry.query.isFetching ? "Collecting project status…" : "Current project status is unavailable."}
            {telemetry.age !== null && ` Last successful snapshot was ${Math.round(telemetry.age)} seconds ago.`}
          </AlertDescription>
        </Alert>}
        {needAttention.length > 0 && (
          <Alert variant="destructive" className="mb-4">
            <AlertTriangle size={14} />
            <AlertTitle>{needAttention.length} {needAttention.length === 1 ? "instance needs" : "instances need"} attention</AlertTitle>
            <AlertDescription>
              <span className="flex flex-wrap gap-x-4 gap-y-1">
                {needAttention.map(({ instance, observed }) => (
                  <Link key={instance.id} to={`/instances/${instance.id}`} className="ext-link">{instance.name} <span className="text-[var(--dim)]">· {observed.alerts[0]?.message ?? projectStatusLabel(observed.displayState)}</span></Link>
                ))}
              </span>
            </AlertDescription>
          </Alert>
        )}

        <TooltipProvider>
          <div className="card">
            {projects.length > 0 && <div className={styles.filters}>
              <div className={styles.listToolbar}>
                <label className={styles.searchBox}>
                  <Search size={13} />
                  <input type="search" value={filters.query} onChange={(e) => setFilters({ ...filters, query: e.target.value }, true)}
                    placeholder="Search by name, repo or domain" aria-label="Search projects" />
                </label>
                <ProjectPicker items={scopeItems} selected={scope} onChange={changeScope} align="end" />
                <OrganizationFilterButton filters={filters} facets={organization.facets} onChange={setFilters} />
                <Field label="Group by" htmlFor="projects-group-by">
                  <AppSelect id="projects-group-by" value={groupBy} options={GROUP_BY_OPTIONS} onValueChange={(value) => setGroupBy(value as GroupBy)} />
                </Field>
              </div>
              <OrganizationFilterChips filters={filters} facets={organization.facets} onChange={setFilters} onClear={clearFilters}
                scopeLabel={scope.length ? `Project scope · ${organization.scopedTotal} of ${organization.inventoryTotal}` : undefined} />
              {selecting && <div className={styles.selectionBar} aria-label="Project selection" role="group">
                <p role="status">{selected.size} selected{hiddenCount > 0 ? ` · ${hiddenCount} outside the current view` : ""}{unavailableCount > 0 ? ` · ${unavailableCount} unavailable` : ""}</p>
                <div className="form-actions">
                  <Button type="button" size="sm" variant="outline" disabled={visibleIds.size === 0 || [...visibleIds].every((id) => selected.has(id))}
                    onClick={() => setSelected((current) => new Set([...current, ...visibleIds]))}>Select all visible ({visibleIds.size})</Button>
                  {unavailableCount > 0 && <Button type="button" size="sm" variant="outline" onClick={() => setSelected(new Set(selectedProjects.map(({ id }) => id)))}>Remove unavailable</Button>}
                  <Button ref={editTrigger} type="button" size="sm" disabled={selectedProjects.length === 0 || unavailableCount > 0} onClick={() => setEditing(true)}>Edit organization</Button>
                  <Button type="button" size="sm" variant="ghost" disabled={selected.size === 0} onClick={() => setSelected(new Set())}>Clear selection</Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => { endSelection(); requestAnimationFrame(() => selectionTrigger.current?.focus()); }}>Exit selection</Button>
                </div>
              </div>}
            </div>}
            {loading ? (
              <div className="empty">Loading...</div>
            ) : visibleProjects.length === 0 ? (
              !projects.length ? <FirstRun onAdd={() => openWizard()} /> : <div className="empty">
                <p>No projects match these filters.</p>
                <Button type="button" size="sm" variant="outline" className="mt-3" onClick={clearFilters}>Reset filters</Button>
              </div>
            ) : (
              <div className="table-wrap">
                <table role="table" className={styles.projectTable}>
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th>Status</th>
                      <th>Deployed commit</th>
                      <th>Domain</th>
                      <th><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  {organization.sections.map((section, index) => {
                    const flat = groupBy === "none";
                    const open = flat || !collapsed.has(section.key);
                    const id = `${sectionId}-${index}`;
                    const { ready, attention, unconfirmed } = summarizeOrganization(section.items, signals);
                    const count = section.items.length;
                    return <Fragment key={section.key}>
                      {!flat && <tbody>
                        <tr className={styles.sectionRow}>
                          <th colSpan={5}>
                            <button type="button" aria-expanded={open} aria-controls={id} className={styles.sectionToggle} onClick={() => toggleSection(section.key)}>
                              <ChevronRight size={14} className={cn(styles.sectionChevron, open && styles.sectionChevronOpen)} />
                              <strong>{section.label}</strong>
                              <span className={styles.sectionCounts}>
                                <span>{count} {count === 1 ? "project" : "projects"}</span>
                                <span>{unconfirmed === count ? "Unconfirmed" : `${ready}/${count} ready`}</span>
                                {unconfirmed > 0 && unconfirmed < count && <span>{unconfirmed} unconfirmed</span>}
                                {attention > 0 && <span className={styles.sectionAttention}>{attention} {telemetry.stale ? "last known" : "need attention"}</span>}
                              </span>
                            </button>
                          </th>
                        </tr>
                      </tbody>}
                      <tbody id={id} hidden={!open}>{open && section.items.map(({ project }) => renderProjectRow(project))}</tbody>
                    </Fragment>;
                  })}
                </table>
              </div>
            )}
          </div>
        </TooltipProvider>
      </main>

      {wizard && (
        <NewProjectWizard
          key={wizard.key}
          projects={projectViews}
          credentials={credentials}
          resumeProject={wizard.resume}
          onClose={closeWizard}
        />
      )}
      {editing && <BulkOrganizationDialog selected={selectedProjects} inventory={projects} hiddenCount={hiddenCount}
        onClose={() => setEditing(false)} onSaved={refresh} onDone={endSelection}
        focusAfterClose={() => requestAnimationFrame(() => (editTrigger.current ?? selectionTrigger.current)?.focus())} />}
    </>
  );
}
