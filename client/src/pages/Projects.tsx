import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { ChevronRight, ListChecks, Loader, Plus, Search } from "lucide-react";
import { api } from "../api/client";
import type { Instance, ProjectView } from "../api/types";
import { AppSelect } from "../components/AppSelect";
import { useDeployPanel } from "../components/deploy/DeployPanel";
import { OrganizationFilterButton, OrganizationFilterChips } from "../components/OrganizationFilters";
import { NewProjectWizard } from "../components/project-wizard/NewProjectWizard";
import { StatusAge } from "../components/StatusAge";
import { Button } from "../components/ui/button";
import { Segmented } from "../components/ui/segmented";
import { useSystem } from "../context/SystemContext";
import { useLocalTelemetry } from "../hooks/useLocalTelemetry";
import { usePhone } from "../hooks/useMediaQuery";
import { useProjectInventoryView } from "../hooks/useProjectInventoryView";
import { notify } from "../lib/notify";
import { summarizeProject, type ProjectSummary } from "../lib/overview";
import { toInventoryItem, type ProjectInventoryItem } from "../lib/projectInventory";
import { deriveOrganization, inventoryOrganization, ORGANIZATION_DIMENSIONS, type GroupBy } from "../lib/projectOrganization";
import { cn } from "../lib/utils";
import { BulkOrganizationDialog } from "./projects/BulkOrganizationDialog";
import { FirstRun } from "./projects/FirstRun";
import { ProjectRow } from "./projects/ProjectRow";
import styles from "./projects/ProjectList.module.scss";

const EMPTY_PROJECTS: ProjectView[] = [];
const GROUPS: { value: GroupBy; label: string }[] = [
  { value: "group", label: "By group" }, { value: "purpose", label: "By purpose" }, { value: "environment", label: "By environment" }, { value: "none", label: "No groups" },
];

type Show = "all" | "live" | "needs" | "paused";
const SHOWN: Record<Show, (summary: ProjectSummary | undefined) => boolean> = {
  all: () => true,
  live: (summary) => summary?.status === "ready",
  needs: (summary) => !!summary?.needs,
  paused: (summary) => summary?.status === "paused",
};

export default function Projects() {
  const { projects: loaded, refreshProjects: refresh } = useSystem();
  const openPanel = useDeployPanel();
  const telemetry = useLocalTelemetry();
  const [params, setParams] = useSearchParams();
  const view = useProjectInventoryView("projects", { keepScope: false });
  const { groupBy, scope, scopeIds, filters, setFilters, clearFilters, collapsed } = view;
  const id = useId();
  const phone = usePhone();
  const views = loaded ?? EMPTY_PROJECTS;
  const projects = useMemo(() => views.map(toInventoryItem), [views]);
  const summaries = useMemo(() => new Map(projects.map((project) => [project.id, summarizeProject(project.instances, telemetry.projects)] as const)), [projects, telemetry.projects]);
  const inventory = useMemo(() => [...projects].sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name) || a.id - b.id).map(inventoryOrganization), [projects]);

  const show: Show = (Object.keys(SHOWN) as Show[]).find((key) => key === params.get("show")) ?? "all";
  const filtered = useMemo(() => deriveOrganization(inventory, { scope: scopeIds, filters }), [inventory, scopeIds, filters]);
  const organization = useMemo(() => deriveOrganization(filtered.items.filter(({ project }) => SHOWN[show](summaries.get(project.id))), { groupBy }), [filtered.items, groupBy, show, summaries]);
  const counted = (key: Show) => filtered.items.filter(({ project }) => SHOWN[key](summaries.get(project.id))).length;
  const narrowed = !!(scopeIds.size || filters.query.trim() || filters.tags.kind !== "any" || ORGANIZATION_DIMENSIONS.some((dimension) => filters[dimension].kind !== "any"));

  const cpu = useQuery({ queryKey: ["projects-cpu"], queryFn: () => api.getProjectResourcesTimeseries({ hours: 24, metric: "cpu" }), staleTime: 5 * 60_000, retry: false });
  const usage = useMemo(() => new Map(cpu.data?.series.map((series) => [series.projectId, series.values] as const)), [cpu.data]);
  const credentials = useQuery({ queryKey: ["credentials", "list"], queryFn: api.listCredentials, staleTime: 60_000 }).data ?? [];

  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [editing, setEditing] = useState(false);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const selectTrigger = useRef<HTMLButtonElement>(null);
  const visible = organization.sections.flatMap(({ key, items }) => groupBy !== "none" && collapsed.has(key) ? [] : items.map(({ project }) => project.id));
  const selectedProjects = projects.filter((project) => selected.has(project.id));
  const hidden = selectedProjects.filter((project) => !visible.includes(project.id)).length;

  const [wizard, setWizard] = useState<{ key: number; resume: Instance | null } | null>(null);
  const openWizard = (resume: Instance | null = null) => setWizard((current) => ({ key: (current?.key ?? 0) + 1, resume }));

  // `?new=1` starts a project, `?setup=<instance>` continues one that was left unfinished.
  const setup = Number(params.get("setup"));
  const unfinished = setup ? projects.flatMap((project) => project.instances).find((instance) => instance.id === setup) ?? null : null;
  const starting = params.has("new");
  useEffect(() => {
    if (!unfinished && !starting) return;
    openWizard(unfinished);
    setParams((current) => { const next = new URLSearchParams(current); next.delete("setup"); next.delete("new"); return next; }, { replace: true });
  }, [unfinished, starting, setParams]);

  function changeShow(next: Show) {
    setParams((current) => { const search = new URLSearchParams(current); if (next === "all") search.delete("show"); else search.set("show", next); return search; }, { replace: true });
  }

  async function togglePinned(project: ProjectInventoryItem) {
    try {
      if (project.favorite) await api.unfavoriteProject(project.id); else await api.favoriteProject(project.id);
      refresh();
    } catch (error) { notify.error(error, "Could not change the pinned projects"); }
  }

  function endSelection() {
    setEditing(false); setSelecting(false); setSelected(new Set());
    requestAnimationFrame(() => selectTrigger.current?.focus());
  }

  const row = ({ project }: { project: ProjectInventoryItem }) => (
    <ProjectRow key={project.id} project={project} summary={summaries.get(project.id)} usage={project.primary ? usage.get(project.primary.id) : undefined}
      selection={selecting ? { checked: selected.has(project.id), onChange: (checked) => setSelected((current) => { const next = new Set(current); if (checked) next.add(project.id); else next.delete(project.id); return next; }) } : undefined}
      onPin={() => void togglePinned(project)} onOpen={openPanel} onResume={openWizard} />
  );

  const age = <StatusAge stale={telemetry.stale} age={telemetry.age} checking={telemetry.checking} />;
  const select = !selecting && <Button ref={selectTrigger} type="button" variant="outline" size={phone ? "icon" : "default"} aria-label={phone ? "Select projects" : undefined} onClick={() => setSelecting(true)}><ListChecks />{!phone && "Select"}</Button>;

  return (
    <main className="main main-wide">
      <header className={styles.heading}>
        <h1>Projects {!phone && age}</h1>
        {projects.length > 0 && !phone && <div>
          {select}
          <Button type="button" onClick={() => openWizard()}><Plus />New project</Button>
        </div>}
      </header>

      {loaded === null ? <div className="empty" role="status"><Loader size={16} className="spin" /> Loading the projects…</div>
        : projects.length === 0 ? <FirstRun onAdd={() => openWizard()} />
        : <>
          <div className={styles.toolbar}>
            <label className={styles.search}><Search size={15} />
              <input type="search" value={filters.query} onChange={(event) => setFilters({ ...filters, query: event.target.value }, true)} placeholder="Filter by name, repository, domain or tag" aria-label="Filter projects" />
            </label>
            {phone && <Button type="button" size="icon" aria-label="New project" onClick={() => openWizard()}><Plus /></Button>}
            <Segmented label="Show" value={show} onChange={changeShow} options={[
              { value: "all", label: "All", count: counted("all") }, { value: "live", label: "Live", count: counted("live") },
              { value: "needs", label: "Needs you", count: counted("needs") }, { value: "paused", label: "Paused", count: counted("paused") },
            ]} />
            <div className={styles.more}>
              <OrganizationFilterButton filters={filters} facets={filtered.facets} onChange={setFilters} />
              <AppSelect ariaLabel="Group projects" value={groupBy} options={GROUPS} onValueChange={(value) => view.setGroupBy(value as GroupBy)} />
              {phone && select}
            </div>
          </div>
          <OrganizationFilterChips filters={{ ...filters, query: "" }} facets={filtered.facets} onChange={(next) => setFilters({ ...next, query: filters.query })} onClear={clearFilters}
            scopeLabel={scope.length ? `Only ${filtered.scopedTotal} of ${filtered.inventoryTotal} projects` : undefined} />
          {phone && age}
          {telemetry.stale && !telemetry.checking && <p className={styles.stale} role="status">The state of the projects could not be read just now, so what you see may be out of date.</p>}

          {selecting && <div className={styles.selection} role="group" aria-label="Selected projects">
            <span role="status">{selected.size} selected{hidden > 0 ? `, ${hidden} of them not shown` : ""}</span>
            <Button type="button" size="sm" variant="ghost" disabled={visible.every((project) => selected.has(project))} onClick={() => setSelected((current) => new Set([...current, ...visible]))}>Select all {visible.length}</Button>
            <Button ref={editTrigger} type="button" size="sm" disabled={selectedProjects.length === 0} onClick={() => setEditing(true)}>Edit group and tags</Button>
            <Button type="button" size="sm" variant="outline" onClick={endSelection}>Done</Button>
          </div>}

          {organization.items.length === 0 ? <div className="empty">
            <p>{narrowed ? "No project matches the filter." : show === "needs" ? "Nothing needs you." : `No project is ${show === "paused" ? "paused" : "live"}.`}</p>
            <Button type="button" size="sm" variant="outline" className="mt-3" onClick={() => { if (narrowed) clearFilters(); else changeShow("all"); }}>Show all projects</Button>
          </div> : <div className={styles.list}>
            {organization.sections.map((section, index) => {
              const open = groupBy === "none" || !collapsed.has(section.key);
              const listId = `${id}-${index}`;
              return <section key={section.key} aria-label={section.label}>
                {groupBy !== "none" && <button type="button" className={styles.group} aria-expanded={open} aria-controls={listId} onClick={() => view.toggleSection(section.key)}>
                  <ChevronRight size={15} className={cn(open && styles.open)} /><strong>{section.label}</strong><span>{section.items.length}</span>
                </button>}
                <ul id={listId} hidden={!open}>{open && section.items.map(row)}</ul>
              </section>;
            })}
          </div>}
        </>}

      {wizard && <NewProjectWizard key={wizard.key} projects={views} credentials={credentials} resumeProject={wizard.resume} onClose={() => { setWizard(null); refresh(); }} />}
      {editing && <BulkOrganizationDialog selected={selectedProjects} inventory={projects} hiddenCount={hidden} onClose={() => setEditing(false)} onSaved={refresh} onDone={endSelection}
        focusAfterClose={() => requestAnimationFrame(() => (editTrigger.current ?? selectTrigger.current)?.focus())} />}
    </main>
  );
}
