import { useId, useMemo } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, Search } from "lucide-react";
import type { PeerTarget, RemoteProject } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { OrganizationFilterButton, OrganizationFilterChips } from "../../components/OrganizationFilters";
import { ProjectOrganizationMeta } from "../../components/ProjectOrganizationMeta";
import { ProjectPicker } from "../../components/ProjectPicker";
import { TimeAgo } from "../../components/TimeAgo";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { useProjectInventoryView } from "../../hooks/useProjectInventoryView";
import { deriveOrganization, GROUP_BY_OPTIONS, statusOrganization, summarizeOrganization, type GroupBy } from "../../lib/projectOrganization";
import { cn } from "../../lib/utils";
import { ProjectStateBadge } from "./projectState";
import styles from "../Projects.module.scss";

/** Uses only the peer's authorized project list. Each peer keeps its own browser preferences. */
export function PeerProjectsInventory({ peer, projects, stale, fetchedAt }: {
  peer: PeerTarget;
  projects: RemoteProject[];
  stale: boolean;
  fetchedAt?: string;
}) {
  const view = useProjectInventoryView(`peer-${peer.instanceId}-projects`);
  const id = useId();
  const items = useMemo(() => [...projects].sort((a, b) =>
    Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name) || a.id - b.id).map(statusOrganization), [projects]);
  const scope = useMemo(() => projects.map((project) => ({ value: String(project.id), label: project.name, group: project.group ?? null })), [projects]);
  const { groupBy, filters, scopeIds } = view;
  const organization = useMemo(() => deriveOrganization(items, { groupBy, filters, scope: scopeIds }), [items, groupBy, filters, scopeIds]);
  const signals = useMemo(() => new Map(projects.map(({ id, status }) => [id, {
    state: stale ? "unknown" as const : status?.state ?? "unknown",
    needsAttention: status?.state === "down" || status?.state === "problem",
  }])), [projects, stale]);

  if (!projects.length) return <div className="empty">{peer.name} has no projects available in this connection.</div>;

  return <section className="card" aria-label="Peer project inventory">
    <div className={styles.filters}>
      <div className={styles.listToolbar}>
        <label className={styles.searchBox}>
          <Search size={13} />
          <input type="search" value={filters.query} onChange={(event) => view.setFilters({ ...filters, query: event.target.value }, true)}
            placeholder="Search by name, repo or domain" aria-label="Search peer projects" />
        </label>
        <ProjectPicker items={scope} selected={view.scope} onChange={view.changeScope} align="end" />
        <OrganizationFilterButton filters={filters} facets={organization.facets} onChange={view.setFilters} />
        <Field label="Group by" htmlFor={id + "-group-by"}>
          <AppSelect id={id + "-group-by"} value={groupBy} onValueChange={(value) => view.setGroupBy(value as GroupBy)} options={GROUP_BY_OPTIONS} />
        </Field>
      </div>
      <p className="text-xs text-[var(--dim)]" role="status">
        {organization.items.length} of {organization.scopedTotal} projects on {peer.name}
        {fetchedAt && <> · {stale ? "last known" : "fetched"} <TimeAgo ts={fetchedAt} /></>}
      </p>
      <OrganizationFilterChips filters={filters} facets={organization.facets} onChange={view.setFilters} onClear={view.clearFilters}
        scopeLabel={view.scope.length ? `Project scope · ${organization.scopedTotal} of ${organization.inventoryTotal}` : undefined} />
    </div>

    {organization.items.length === 0 ? <div className="empty">
      <p>No projects match these filters.</p>
      <Button type="button" size="sm" variant="outline" className="mt-3" onClick={view.clearFilters}>Reset filters</Button>
    </div> : organization.sections.map((section, index) => {
      const open = groupBy === "none" || !view.collapsed.has(section.key);
      const sectionId = id + "-projects-" + index;
      const count = section.items.length;
      const { ready, attention, unconfirmed } = summarizeOrganization(section.items, signals);
      return <div key={section.key}>
        {groupBy !== "none" && <button type="button" className={styles.sectionToggle} aria-expanded={open} aria-controls={sectionId}
          onClick={() => view.toggleSection(section.key)}>
          <ChevronRight size={14} className={cn(styles.sectionChevron, open && styles.sectionChevronOpen)} />
          <strong>{section.label}</strong>
          <span className={styles.sectionCounts}>
            <span>{count} {count === 1 ? "project" : "projects"}</span>
            <span>{unconfirmed === count ? "Unconfirmed" : `${ready}/${count} ready`}</span>
            {unconfirmed > 0 && unconfirmed < count && <span>{unconfirmed} unconfirmed</span>}
            {attention > 0 && <span className={styles.sectionAttention}>{attention} need attention{stale && " (last known)"}</span>}
          </span>
        </button>}
        <ul id={sectionId} hidden={!open}>
          {open && section.items.map(({ project }) => (
            <li key={project.id} className="grid min-w-0 gap-2 border-b border-border px-2 py-3 text-[13px] last:border-b-0 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
              <div className="grid min-w-0 gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link to={`/peers/${peer.id}/projects/${project.id}`} className="ext-link font-medium wrap-anywhere">{project.name}</Link>
                  <ProjectStateBadge state={stale ? undefined : project.status?.state} />
                </div>
                <ProjectOrganizationMeta group={project.group} classification={project.classification} groupBy={groupBy} />
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--dim)]">
                {!stale && project.status && project.status.containers.total > 0 && <span>{project.status.containers.running}/{project.status.containers.total} containers</span>}
                {project.githubRepo && <span className="mono wrap-anywhere">{project.githubRepo}{project.branch ? `@${project.branch}` : ""}</span>}
                {project.domains.slice(0, 2).map((domain) => <span key={domain.id} className="mono wrap-anywhere">{domain.domain}</span>)}
                {project.domains.length > 2 && <span>+{project.domains.length - 2}</span>}
                {project.lastCommit?.at && <span>Commit <TimeAgo ts={project.lastCommit.at} /></span>}
              </div>
            </li>
          ))}
        </ul>
      </div>;
    })}
  </section>;
}
