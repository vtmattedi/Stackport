import { useId, useMemo } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, Search } from "lucide-react";
import type { PeerTarget, RemoteProject } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { OrganizationFilterButton, OrganizationFilterChips } from "../../components/OrganizationFilters";
import { ProjectGlyph } from "../../components/ProjectGlyph";
import { TimeAgo } from "../../components/TimeAgo";
import { Button } from "../../components/ui/button";
import { useProjectInventoryView } from "../../hooks/useProjectInventoryView";
import { deriveOrganization, GROUP_BY_OPTIONS, statusOrganization, type GroupBy } from "../../lib/projectOrganization";
import { projectStatusLabel } from "../../lib/projectStatus";
import { cn } from "../../lib/utils";
import styles from "../projects/ProjectList.module.scss";

/** Uses only the peer's authorized project list. Each peer keeps its own browser preferences. */
export function PeerProjectsInventory({ peer, projects, stale, fetchedAt }: {
  peer: PeerTarget;
  projects: RemoteProject[];
  stale: boolean;
  fetchedAt?: string;
}) {
  const view = useProjectInventoryView(`peer-${peer.instanceId}-projects`, { keepScope: false });
  const id = useId();
  const items = useMemo(() => [...projects].sort((a, b) =>
    Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name) || a.id - b.id).map(statusOrganization), [projects]);
  const { groupBy, filters, scopeIds } = view;
  const organization = useMemo(() => deriveOrganization(items, { groupBy, filters, scope: scopeIds }), [items, groupBy, filters, scopeIds]);
  if (!projects.length) return <div className="empty">{peer.name} has no projects available in this connection.</div>;

  return <section aria-label="Projects on this server">
    <div className={styles.toolbar}>
      <label className={styles.search}><Search size={15} />
        <input type="search" value={filters.query} onChange={(event) => view.setFilters({ ...filters, query: event.target.value }, true)}
          placeholder="Filter by name, repository, domain or tag" aria-label="Filter projects" />
      </label>
      <div className={styles.more}>
        <OrganizationFilterButton filters={filters} facets={organization.facets} onChange={view.setFilters} />
        <AppSelect ariaLabel="Group projects" value={groupBy} onValueChange={(value) => view.setGroupBy(value as GroupBy)} options={GROUP_BY_OPTIONS} />
      </div>
    </div>
    <OrganizationFilterChips filters={{ ...filters, query: "" }} facets={organization.facets} onChange={(next) => view.setFilters({ ...next, query: filters.query })} onClear={view.clearFilters}
      scopeLabel={view.scope.length ? `Only ${organization.scopedTotal} of ${organization.inventoryTotal} projects` : undefined} />
    {stale && <p className={styles.stale} role="status">{peer.name} does not answer now. This is what it last sent{fetchedAt && <>, <TimeAgo ts={fetchedAt} /></>}.</p>}

    {organization.items.length === 0 ? <div className="empty">
      <p>No project matches the filter.</p>
      <Button type="button" size="sm" variant="outline" className="mt-3" onClick={view.clearFilters}>Show all projects</Button>
    </div> : <div className={styles.list}>{organization.sections.map((section, index) => {
      const open = groupBy === "none" || !view.collapsed.has(section.key);
      const sectionId = `${id}-${index}`;
      return <section key={section.key} aria-label={section.label}>
        {groupBy !== "none" && <button type="button" className={styles.group} aria-expanded={open} aria-controls={sectionId} onClick={() => view.toggleSection(section.key)}>
          <ChevronRight size={15} className={cn(open && styles.open)} /><strong>{section.label}</strong><span>{section.items.length}</span>
        </button>}
        <ul id={sectionId} hidden={!open}>{open && section.items.map(({ project }) => {
          const status = stale ? "unknown" : project.status?.state ?? "unknown";
          const site = project.domains[0];
          return <li key={project.id} className={styles.row}>
            <ProjectGlyph status={status} plates={project.status?.containers.total || 1} size={30} />
            <span className={styles.name}><Link to={`/peers/${peer.id}/projects/${project.id}`}>{project.name}</Link>{project.branch && <small>{project.branch}</small>}</span>
            <span className={styles.status} data-status={status}>{projectStatusLabel(status)}</span>
            <span className={styles.site}>{site && <span className="mono">{site.domain}</span>}{project.domains.length > 1 && <small> +{project.domains.length - 1}</small>}</span>
            <span className={styles.commit}>{project.githubRepo ?? "Uploaded files"}{project.lastCommit?.at && <>, <TimeAgo ts={project.lastCommit.at} /></>}</span>
          </li>;
        })}</ul>
      </section>;
    })}</div>}
  </section>;
}
