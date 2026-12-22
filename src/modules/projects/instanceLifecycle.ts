import { getDatabase } from "../../config/database";
import { attachDomains, type ProjectDomain } from "../ingress/domains";
import { addManagedProjectDomain, getDefaultManagedDomain, reserveLabel } from "../ingress/managedDomains";
import { isValidBranchName } from "./branchName";
import { getInstance, getProjectRecord, listProjectRecords } from "./instances";
import { parseEnvironmentLabel } from "./operations";
import { insertInstance } from "./instanceRows";
import { isProjectBeingDeleted } from "./destroy";
import { DEPLOY_TRIGGERS, parseDeployTrigger, type EnvMode, type InstanceContext, type ProjectRecord } from "./types";

export class InstanceError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export type InstanceView = InstanceContext & { domains: ProjectDomain[] };

export interface CreateInstanceInput {
  name?: unknown;
  branch?: unknown;
  environment?: unknown;
  envMode?: unknown;
  deployTrigger?: unknown;
  /** Generate a hostname from the default base domain. Optional; an instance can be created with none. */
  generateHostname?: unknown;
  commentOnPullRequest?: unknown;
}

/** The portable settings a new instance starts with. Domains, secrets, IDs and runtime state are never copied. */
const PORTABLE = ["compose_file", "available_compose_files", "internal_port", "health_check_endpoint", "health_check_interval_s", "deploy_health_grace_s",
  "auto_rollback_unhealthy", "github_deploy_on", "volumes_managed", "ingress_isolated"] as const;

export function listInstanceViews(projectId: number): InstanceView[] {
  return attachDomains(listProjectInstanceContexts(projectId));
}

function listProjectInstanceContexts(projectId: number): InstanceContext[] {
  const ids = getDatabase().prepare("SELECT id FROM project_instances WHERE project_id = ? ORDER BY (id = (SELECT primary_instance_id FROM projects WHERE id = ?)) DESC, name COLLATE NOCASE").all(projectId, projectId) as { id: number }[];
  return ids.map((r) => getInstance(r.id)).filter((i): i is InstanceContext => !!i);
}

/** Adds a secondary instance to a project. The caller queues its first deploy once this has committed. */
export function createInstance(projectId: number, input: CreateInstanceInput): InstanceView {
  const db = getDatabase();
  const branch = typeof input.branch === "string" ? input.branch.trim() : "";
  if (branch && !isValidBranchName(branch)) throw new InstanceError(400, "Choose a valid Git branch.");
  const envMode: EnvMode = input.envMode === undefined || input.envMode === "independent" ? "independent" : input.envMode === "shared_primary" ? "shared_primary" : (() => { throw new InstanceError(400, "Choose independent or shared_primary env files."); })();
  const environment = input.environment === undefined || input.environment === null || input.environment === "" ? null : parseEnvironmentLabel(input.environment);
  if (input.deployTrigger !== undefined && !(DEPLOY_TRIGGERS as readonly unknown[]).includes(input.deployTrigger)) throw new InstanceError(400, "Choose a valid deploy trigger.");
  const trigger = parseDeployTrigger(input.deployTrigger ?? "manual");
  if (isProjectBeingDeleted(projectId)) throw new InstanceError(409, "This project is being deleted.");
  return db.transaction(() => {
    const project = getProjectRecord(projectId);
    if (!project || project.primaryInstanceId === null) throw new InstanceError(404, "Project not found.");
    if (project.sourceType !== "github" || !project.githubRepo) throw new InstanceError(400, "Additional instances belong to a GitHub project.");
    const primary = getInstance(project.primaryInstanceId);
    if (!primary) throw new InstanceError(404, "Project not found.");
    if (!branch) throw new InstanceError(400, "Choose the branch this instance deploys.");
    const name = (typeof input.name === "string" && input.name.trim() ? input.name.trim() : branch).slice(0, 80);
    if (db.prepare("SELECT 1 FROM project_instances WHERE project_id = ? AND name = ? COLLATE NOCASE").get(projectId, name)) {
      throw new InstanceError(409, "This project already has an instance with that name.");
    }
    if (input.commentOnPullRequest === true && project.githubAuthMode !== "app") throw new InstanceError(400, "Posting the URL to a pull request requires the GitHub App.");
    const generate = input.generateHostname === true;
    const base = generate ? getDefaultManagedDomain() : null;
    if (generate && !base) throw new InstanceError(409, "Add a default base domain in Settings > Domains to generate a hostname.");
    const source = db.prepare(`SELECT ${PORTABLE.join(", ")} FROM project_instances WHERE id = ?`).get(primary.id) as Record<string, string | number | null>;
    const instanceId = insertInstance(projectId, project.name, {
      name, environment, desiredBranch: branch, deployTrigger: trigger, envMode,
      commentOnPullRequest: input.commentOnPullRequest === true, copied: source,
    });
    const domains: ProjectDomain[] = [];
    if (base) domains.push(addManagedProjectDomain(instanceId, base.id, reserveLabel(base, `${project.name.slice(0, 25)}-${name}`)));
    const created = getInstance(instanceId) as InstanceContext;
    return { ...created, domains };
  }).immediate();
}

export type ProjectView = ProjectRecord & { instances: InstanceView[] };

/** Every project with its instances and their domains: what the dashboard lists. */
export function listProjectViews(): ProjectView[] {
  return listProjectRecords().map((project) => ({ ...project, instances: listInstanceViews(project.id) }));
}

export function getProjectView(projectId: number): ProjectView | null {
  const project = getProjectRecord(projectId);
  return project ? { ...project, instances: listInstanceViews(projectId) } : null;
}
