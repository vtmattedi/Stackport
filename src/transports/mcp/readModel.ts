import { getDatabase } from "../../config/database";
import { rowToProject, type Project, type ProjectRow } from "../../modules/projects/types";
import { actionRegistry, projectRepoKey } from "../../modules/actions/registry";
import { getAppVersion } from "../../modules/maintenance/version";
import { getContainerListCached } from "../../integrations/docker/statusCache";
import { listProjectDeployments } from "../../modules/deployments/history";
import { listProjectDomains } from "../../modules/ingress/domains";
import { listManagedDomains } from "../../modules/ingress/managedDomains";
import { listInstallations, listRepositories as listGithubAppRepositories } from "../../modules/github/store";
import { projectForRepository } from "../../modules/github/importer";
import { expectedComposeProjectName } from "../../modules/projects/workspace";
import { listNetworkGroups } from "../../modules/projects/networkGroups";
import { getNetworkGroupView, type NetworkGroupView } from "../../modules/deployments/networkGroupAssignment";
import { groupAlias } from "../../shared/networkGroups";
import { getNetworkOverview } from "../../modules/maintenance/networks";
import { checkProjectIngress, type IngressStatus } from "../../modules/ingress/health";

/**
 * What the read-only MCP tools return. Every field is picked by name here, never by
 * spreading a database row or entity, so a column added later can't leak by accident.
 * Never included: anything stored encrypted, credential ids, env files (names or
 * values), nginx extra config, webhook slugs or secrets, build and action logs.
 * tests/mcpHttp.test.ts checks the exact key sets.
 */

export interface ProjectSummaryView {
  branchParentId?: number;
  id: number;
  name: string;
  group: string | null;
  purpose: string | null;
  environment: string | null;
  tags: string[];
  sourceType: "github" | "upload";
  repo: string | null;
  branch: string | null;
  deployTrigger: string;
  paused: boolean;
  health: { status: "up" | "down" | "unknown"; lastCheckedAt: string | null; responseMs: number | null };
  lastCommit: { sha: string; message: string | null; author: string | null; at: string | null } | null;
  pendingDeploySha: string | null;
  domains: { hostname: string; ssl: boolean }[];
}

export interface ProjectDetailView extends ProjectSummaryView {
  composeFile: string | null;
  deployments: {
    status: string;
    commitSha: string | null;
    branch: string | null;
    triggeredBy: string;
    createdAt: string;
    blockedReason: string | null;
    unhealthy: boolean;
    rolledBackFrom: boolean;
  }[];
  containers: { service: string | null; state: string; status: string; image: string }[];
  runningAction: { kind: string; startedAt: string } | null;
}

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** `owner/name` only. Anything else (a URL, possibly with credentials in it) is
 *  reduced to its path, or dropped. */
export function safeRepo(value: string | null): string | null {
  if (!value) return null;
  if (REPO_RE.test(value)) return value;
  try {
    const path = new URL(value).pathname.replace(/^\/+/, "").replace(/\.git$/, "");
    return REPO_RE.test(path) ? path : null;
  } catch {
    return null;
  }
}

function summarize(project: Project): ProjectSummaryView {
  return {
    id: project.id,
    ...(project.branchParentId ? { branchParentId: project.branchParentId } : {}),
    name: project.name,
    group: project.groupName,
    purpose: project.classification?.purpose ?? null,
    environment: project.classification?.environment ?? null,
    tags: project.classification?.tags ?? [],
    sourceType: project.sourceType,
    repo: safeRepo(project.githubRepo),
    branch: project.autoDeployBranch,
    deployTrigger: project.deployTrigger,
    paused: project.paused,
    health: { status: project.lastStatus, lastCheckedAt: project.lastCheckedAt, responseMs: project.lastResponseMs },
    lastCommit: project.lastCommitSha
      ? { sha: project.lastCommitSha, message: project.lastCommitMessage, author: project.lastCommitAuthor, at: project.lastCommitAt }
      : null,
    pendingDeploySha: project.pendingDeploySha,
    domains: listProjectDomains(project.id).map((d) => ({ hostname: d.domain, ssl: d.useSsl })),
  };
}

function loadProject(id: number): Project | null {
  const row = getDatabase().prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow | undefined;
  return row ? rowToProject(row) : null;
}

export interface ProjectFilter { group?: string; tag?: string; environment?: string; purpose?: string }

const same = (a: string | null | undefined, b: string): boolean => (a ?? "").toLowerCase() === b.toLowerCase();

/** Every project, or those matching all the filters given. A `group` of "" means the projects with no group. */
export function listProjectsView(filter: ProjectFilter = {}): ProjectSummaryView[] {
  const rows = getDatabase().prepare("SELECT * FROM projects ORDER BY name").all() as ProjectRow[];
  return rows.map((row) => summarize(rowToProject(row))).filter((project) =>
    (filter.group === undefined || same(project.group, filter.group))
    && (filter.tag === undefined || project.tags.some((tag) => same(tag, filter.tag!)))
    && (filter.environment === undefined || same(project.environment, filter.environment))
    && (filter.purpose === undefined || same(project.purpose, filter.purpose)));
}

export interface ProjectOrganizationView {
  groups: { name: string | null; projects: { id: number; name: string }[] }[];
  environments: { name: string; count: number }[];
  purposes: { name: string; count: number }[];
  tags: { name: string; count: number }[];
}

/** How projects are grouped: each group with its projects (`name: null` is the ungrouped ones), and how many projects use each environment, purpose and tag. */
export function listProjectOrganizationView(): ProjectOrganizationView {
  const projects = listProjectsView();
  const groups = new Map<string | null, { id: number; name: string }[]>();
  const counts = { environments: new Map<string, number>(), purposes: new Map<string, number>(), tags: new Map<string, number>() };
  const bump = (map: Map<string, number>, name: string | null): void => { if (name) map.set(name, (map.get(name) ?? 0) + 1); };
  for (const project of projects) {
    groups.set(project.group, [...(groups.get(project.group) ?? []), { id: project.id, name: project.name }]);
    bump(counts.environments, project.environment);
    bump(counts.purposes, project.purpose);
    for (const tag of project.tags) bump(counts.tags, tag);
  }
  const sorted = (map: Map<string, number>) => [...map].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
  return {
    groups: [...groups].map(([name, members]) => ({ name, projects: members })).sort((a, b) => (a.name === null ? 1 : b.name === null ? -1 : a.name.localeCompare(b.name))),
    environments: sorted(counts.environments), purposes: sorted(counts.purposes), tags: sorted(counts.tags),
  };
}

interface PsEntry {
  Names?: string;
  State?: string;
  Status?: string;
  Image?: string;
  Labels?: string;
}

function labelValue(labels: string, key: string): string | null {
  for (const kv of labels.split(",")) {
    const eq = kv.indexOf("=");
    if (eq > 0 && kv.slice(0, eq) === key) return kv.slice(eq + 1);
  }
  return null;
}

async function projectContainers(project: Project): Promise<ProjectDetailView["containers"]> {
  const res = await getContainerListCached();
  if (!res.ok) return [];
  const composeProject = expectedComposeProjectName(project);
  const out: ProjectDetailView["containers"] = [];
  for (const line of res.stdout.split("\n")) {
    if (!line.trim()) continue;
    let entry: PsEntry;
    try { entry = JSON.parse(line) as PsEntry; } catch { continue; }
    const labels = String(entry.Labels ?? "");
    if (labelValue(labels, "com.docker.compose.project") !== composeProject) continue;
    out.push({
      service: labelValue(labels, "com.docker.compose.service"),
      state: String(entry.State ?? ""),
      status: String(entry.Status ?? ""),
      image: String(entry.Image ?? ""),
    });
  }
  return out;
}

export async function getProjectView(id: number): Promise<ProjectDetailView | null> {
  const project = loadProject(id);
  if (!project) return null;
  const running = actionRegistry.get(projectRepoKey(id));
  return {
    ...summarize(project),
    composeFile: project.composeFile,
    deployments: listProjectDeployments(id, 10).map((d) => ({
      status: d.status,
      commitSha: d.commitSha,
      branch: d.branch,
      triggeredBy: d.triggeredBy,
      createdAt: d.createdAt,
      blockedReason: d.blockedReason,
      unhealthy: d.healthFailedAt !== null,
      rolledBackFrom: d.rolledBackAt !== null,
    })),
    containers: await projectContainers(project),
    runningAction: running && running.status === "running" ? { kind: running.kind, startedAt: running.startedAt } : null,
  };
}

export interface NetworkGroupsView {
  groups: {
    group: string;
    projects: { projectId: number; name: string; services: { service: string; hostname: string }[] }[];
  }[];
}

/** Every network group with its member projects and the hostname each joined service answers to. */
export function listNetworkGroupsView(): NetworkGroupsView {
  return {
    groups: listNetworkGroups().map((entry) => ({
      group: entry.group,
      projects: entry.projects.map((p) => ({
        projectId: p.projectId,
        name: p.name,
        services: p.services.map((service) => ({ service, hostname: groupAlias(p.projectId, service) })),
      })),
    })),
  };
}

/** One project's network group: where it is, what it shares, what it could share, and its peers. */
export async function getProjectNetworkView(id: number): Promise<(NetworkGroupView & { projectId: number }) | null> {
  if (!loadProject(id)) return null;
  return { projectId: id, ...(await getNetworkGroupView(id)) };
}

export interface IngressHealthView {
  projectId: number;
  status: IngressStatus;
  summary: string;
  /** The project has a network of its own instead of the shared ingress network. */
  isolated: boolean;
  nginx: { running: boolean; onSharedNetwork: boolean };
  routes: { domain: string; service: string; port: number; reachable: boolean; failure: string | null }[];
}

/** Whether nginx can reach each routed service of a project, picked field by field. */
export async function getProjectIngressHealthView(id: number): Promise<IngressHealthView | null> {
  if (!loadProject(id)) return null;
  const health = await checkProjectIngress(id);
  return {
    projectId: id,
    status: health.status,
    summary: health.summary,
    isolated: health.isolated,
    nginx: { running: health.nginx.running, onSharedNetwork: health.nginx.onSharedNetwork },
    routes: health.routes.map((r) => ({ domain: r.domain, service: r.service, port: r.port, reachable: r.reachable, failure: r.failure })),
  };
}

export interface ManagedDomainsView {
  domains: { name: string; isDefault: boolean; hostnameCount: number }[];
}

/** The base domains Stackport manages, picked field by field. */
export function listManagedDomainsView(): ManagedDomainsView {
  return { domains: listManagedDomains().map((d) => ({ name: d.name, isDefault: d.isDefault, hostnameCount: d.hostnameCount })) };
}

export interface GithubRepositoriesView {
  repositories: { fullName: string; account: string; private: boolean; archived: boolean; defaultBranch: string | null; project: { id: number; name: string } | null }[];
}

/** The repositories the GitHub App can use, and which are projects already, picked field by field. */
export function listGithubRepositoriesView(): GithubRepositoriesView {
  const accounts = new Map(listInstallations().map((i) => [i.installationId, i]));
  return {
    repositories: listGithubAppRepositories()
      .filter((r) => accounts.get(r.installationId)?.status === "linked")
      .map((r) => ({ fullName: r.fullName, account: accounts.get(r.installationId)?.accountLogin ?? "", private: r.isPrivate, archived: r.archived, defaultBranch: r.defaultBranch, project: projectForRepository(r.repositoryId) })),
  };
}

export interface DockerNetworksView {
  headroom: { capacity: number; used: number; free: number; level: string };
  networks: { name: string; owner: string; ownerKind: string; driver: string; subnets: string[]; slices: number; containers: number }[];
}

/** Docker's networks with who owns each and how much address space it takes, without container names or ids. */
export async function listDockerNetworksView(): Promise<DockerNetworksView> {
  const { networks, headroom } = await getNetworkOverview();
  return {
    headroom: { capacity: headroom.capacity, used: headroom.used, free: headroom.free, level: headroom.level },
    networks: networks.map((n) => ({ name: n.name, owner: n.owner.label, ownerKind: n.owner.kind, driver: n.driver, subnets: n.subnets, slices: n.slices, containers: n.containers.length })),
  };
}

export interface StatusView {
  version: string;
  commit: string | null;
  projects: { total: number; paused: number; up: number; down: number; unknown: number };
}

export async function getStatusView(): Promise<StatusView> {
  const projects = listProjectsView();
  const version = await getAppVersion();
  const count = (status: string): number => projects.filter((p) => !p.paused && p.health.status === status).length;
  return {
    version: version.version,
    commit: version.commit?.shortSha ?? null,
    projects: {
      total: projects.length,
      paused: projects.filter((p) => p.paused).length,
      up: count("up"),
      down: count("down"),
      unknown: count("unknown"),
    },
  };
}
