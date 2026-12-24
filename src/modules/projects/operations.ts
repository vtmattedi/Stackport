/* eslint-disable security/detect-object-injection -- keys come from a fixed list of project fields. */
import { getDatabase } from "../../config/database";
import { rowToCredential, type Credential, type CredentialRow } from "../credentials/types";
import { MIN_HEALTH_INTERVAL_S, type InstanceContext, type ProjectRecord } from "./types";
import { getInstance, getProjectRecord, listProjectRecords } from "./instances";
import { getNginxAppConfig } from "../ingress/nginx/appConfig";
import { addProjectDomain, getProjectDomain, ProjectDomainError } from "../ingress/domains";
import { resolveBaseHostname } from "../ingress/managedDomains";
import { resetGithubTrackingIfChanged } from "../automation/githubPolling";
import { moveWebhookIfRepoChanged } from "../automation/githubWebhooks";
import { encodeClassification } from "./classification";
import { insertInstance } from "./instanceRows";
import { listProjectCertificates } from "../ingress/certificates/projectExports";
import { projectUsesProxyProtocol } from "../ingress/tcp";

export { insertInstance, type NewInstanceRow } from "./instanceRows";

const GITHUB_REPO_RE = /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/;

export function parseProjectGroupName(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || value.trim().length > 100 || /[\r\n\x00-\x1f]/.test(value)) {
    throw new ProjectAdminError(400, "groupName must be a name of at most 100 characters, or null");
  }
  return value.trim() || null;
}

export class ProjectAdminError extends Error {
  constructor(public readonly statusCode: number, message: string) {
    super(message);
    this.name = "ProjectAdminError";
  }
}

function parseClassification(value: unknown): string | null {
  try { return encodeClassification(value); }
  catch { throw new ProjectAdminError(400, "Classification labels must be at most 64 characters, with up to 20 tags."); }
}

/** The labels a project owns (purpose, tags) and the one an instance owns (environment), read from one classification input. */
function splitClassification(value: unknown): { project: string | null; environment: string | null } {
  const encoded = parseClassification(value);
  if (!encoded) return { project: null, environment: null };
  const { purpose, environment, tags } = JSON.parse(encoded) as { purpose: string | null; environment: string | null; tags: string[] };
  return { project: purpose || tags.length ? JSON.stringify({ purpose, environment: null, tags }) : null, environment: environment ?? null };
}

export interface CreateProjectInput {
  groupName?: unknown;
  /** Purpose and tags go to the project; the environment goes to its primary instance. */
  classification?: unknown;
  name?: unknown;
  githubRepo?: unknown;
  credentialId?: unknown;
  githubCredentialId?: unknown;
  sourceType?: unknown;
  /** Settings of the primary instance. */
  instanceName?: unknown;
  internalPort?: unknown;
  healthCheckEndpoint?: unknown;
  healthCheckIntervalS?: unknown;
  domain?: unknown;
  desiredBranch?: unknown;
  useSsl?: unknown;
}

/** Project-level metadata and policy. Runtime settings are changed per instance. */
export interface UpdateProjectInput {
  groupName?: unknown;
  classification?: unknown;
  name?: unknown;
  githubRepo?: unknown;
  credentialId?: unknown;
  githubCredentialId?: unknown;
  composePolicyEnforced?: unknown;
  hardenedDefaults?: unknown;
}

export interface UpdateProjectResult {
  project: ProjectRecord;
  organizationChanged: boolean;
  groupChanged: boolean;
}

/** Runtime settings of one instance. */
export interface UpdateInstanceInput {
  name?: unknown;
  environment?: unknown;
  desiredBranch?: unknown;
  internalPort?: unknown;
  healthCheckEndpoint?: unknown;
  healthCheckDomainId?: unknown;
  healthCheckIntervalS?: unknown;
  deployHealthGraceS?: unknown;
  autoRollbackUnhealthy?: unknown;
  nginxExtraConfig?: unknown;
  nginxExtraBlocks?: unknown;
}

export interface UpdateInstanceResult {
  instance: InstanceContext;
  nginxFieldsChanged: boolean;
  organizationChanged: boolean;
}

export function listProjects(): ProjectRecord[] {
  return listProjectRecords();
}

export function listCredentials(type?: string): Credential[] {
  const rows = type
    ? getDatabase()
      .prepare("SELECT * FROM credentials WHERE type = ? ORDER BY alias ASC")
      .all(type) as CredentialRow[]
    : getDatabase()
      .prepare("SELECT * FROM credentials ORDER BY type ASC, alias ASC")
      .all() as CredentialRow[];
  return rows.map(rowToCredential);
}

export function requireProject(projectId: number): ProjectRecord {
  const project = getProjectRecord(projectId);
  if (!project) throw new ProjectAdminError(404, "Project not found");
  return project;
}

export function requireInstance(instanceId: number): InstanceContext {
  const instance = getInstance(instanceId);
  if (!instance) throw new ProjectAdminError(404, "Instance not found");
  return instance;
}

/** A project's instance, or a 404 that does not reveal whether the instance exists under another project. */
export function requireProjectInstance(projectId: number, instanceId: number): InstanceContext {
  const instance = getInstance(instanceId);
  if (!instance || instance.projectId !== projectId) throw new ProjectAdminError(404, "Instance not found");
  return instance;
}

function parseSourceType(value: unknown): "github" | "upload" {
  return value === "upload" ? "upload" : "github";
}

/** Creates the project and its permanent primary instance together: both exist or neither does. */
export function createProject(input: CreateProjectInput): { project: ProjectRecord; instance: InstanceContext } {
  const sourceType = parseSourceType(input.sourceType);
  const name = parseProjectName(input.name);
  const groupName = parseProjectGroupName(input.groupName);
  const classification = splitClassification(input.classification);
  const internalPort = parseOptionalPortForCreate(input.internalPort);
  const healthCheckEndpoint = parseOptionalHealthEndpointForCreate(input.healthCheckEndpoint);
  const healthCheckIntervalS = parseHealthCheckInterval(input.healthCheckIntervalS, 0);
  const githubRepo = sourceType === "upload" ? parseGithubRepo(input.githubRepo) : parseRequiredGithubRepo(input.githubRepo);
  const credentialId = parseOptionalCredentialId(input.credentialId, "credentialId");
  const githubCredentialId = sourceType === "upload" ? null : parseOptionalCredentialId(input.githubCredentialId, "githubCredentialId");
  const desiredBranch = parseOptionalBranch(input.desiredBranch, null);
  const instanceName = parseInstanceName(input.instanceName ?? desiredBranch ?? "primary");

  const db = getDatabase();
  return db.transaction(() => {
    ensureCredentialExists(credentialId);
    ensureGithubCredentialExists(githubCredentialId);
    ensurePortAvailable(internalPort);
    const now = new Date().toISOString();
    const projectId = Number(db.prepare(
      `INSERT INTO projects (name, group_name, classification_json, github_repo, credential_id, github_credential_id, source_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(name, groupName, classification.project, githubRepo, credentialId, githubCredentialId, sourceType, now, now).lastInsertRowid);
    const instanceId = insertInstance(projectId, name, {
      name: instanceName, environment: classification.environment, desiredBranch, internalPort, healthCheckEndpoint, healthCheckIntervalS,
    });
    db.prepare("UPDATE projects SET primary_instance_id = ? WHERE id = ?").run(instanceId, projectId);
    // The initial domain and its project must either both persist or both roll back.
    // A new project is only routed to a base domain or to a subdomain of one (Domains).
    if (input.domain !== undefined && input.domain !== null && input.domain !== "") {
      try {
        const target = resolveBaseHostname(input.domain);
        addProjectDomain(instanceId, target.hostname, true, "", null, { managedDomainId: target.managedDomainId, label: target.label });
      } catch (err) {
        if (err instanceof ProjectDomainError) throw new ProjectAdminError(err.statusCode, err.message);
        throw err;
      }
    }
    return { project: requireProject(projectId), instance: requireInstance(instanceId) };
  }).immediate();
}

export function parseInstanceName(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new ProjectAdminError(400, "name is required");
  const name = value.trim();
  if (name.length > 100 || /[\r\n\x00-\x1f]/.test(name)) throw new ProjectAdminError(400, "name must be at most 100 characters on one line");
  return name;
}

/** Updates a project's metadata, repository binding and policy. Nothing about a runtime changes here. */
export function updateProject(projectId: number, input: UpdateProjectInput): UpdateProjectResult {
  const db = getDatabase();
  const existing = requireProject(projectId);
  const name = input.name !== undefined ? parseProjectName(input.name) : existing.name;
  const groupName = input.groupName !== undefined ? parseProjectGroupName(input.groupName) : existing.groupName;
  const labels = input.classification !== undefined ? splitClassification(input.classification) : null;
  const classificationJson = labels ? labels.project : existing.classification ? JSON.stringify({ purpose: existing.classification.purpose, environment: null, tags: existing.classification.tags }) : null;
  const groupChanged = groupName !== existing.groupName;
  const classificationChanged = labels !== null && labels.project !== (existing.classification ? JSON.stringify({ purpose: existing.classification.purpose, environment: null, tags: existing.classification.tags }) : null);
  const githubRepo = input.githubRepo !== undefined ? parseOptionalGithubRepoForUpdate(input.githubRepo) : existing.githubRepo;
  const credentialId = input.credentialId !== undefined ? parseNullableCredentialId(input.credentialId, "credentialId") : existing.credentialId;
  const githubCredentialId = input.githubCredentialId !== undefined ? parseNullableCredentialId(input.githubCredentialId, "githubCredentialId") : existing.githubCredentialId;
  const composePolicyEnforced = input.composePolicyEnforced !== undefined ? parseBoolean(input.composePolicyEnforced, "composePolicyEnforced") : existing.composePolicyEnforced;
  const hardenedDefaults = input.hardenedDefaults !== undefined ? parseBoolean(input.hardenedDefaults, "hardenedDefaults") : existing.hardenedDefaults;

  if (!composePolicyEnforced && existing.composePolicyEnforced) {
    const ids = (db.prepare("SELECT id FROM project_instances WHERE project_id = ?").all(projectId) as { id: number }[]).map((row) => row.id);
    if (ids.some((id) => projectUsesProxyProtocol(id) || listProjectCertificates(id).length > 0)) {
      throw new ProjectAdminError(409, "PROXY protocol and managed certificates require Compose policy enforcement.");
    }
  }
  if (githubRepo !== existing.githubRepo && existing.instanceCount > 1) {
    throw new ProjectAdminError(409, "Remove the project's other instances before changing its repository.");
  }
  // A project bound to the App is bound to a repository id, so a new name here would leave the binding pointing at the
  // old repository: clones and webhooks would go to different places. It moves back to a token first.
  if (existing.githubAuthMode === "app" && (githubRepo ?? "").toLowerCase() !== (existing.githubRepo ?? "").toLowerCase()) {
    throw new ProjectAdminError(409, "This project deploys through the GitHub App, which is bound to its repository. Move it back to a token (Project > Settings > GitHub access) before changing the repository.");
  }
  ensureCredentialExists(credentialId);
  ensureGithubCredentialExists(githubCredentialId);

  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare(
      `UPDATE projects SET name = ?, group_name = ?, classification_json = ?, github_repo = ?, credential_id = ?, github_credential_id = ?,
         compose_policy_enforced = ?, hardened_defaults = ?, updated_at = ? WHERE id = ?`
    ).run(name, groupName, classificationJson, githubRepo, credentialId, githubCredentialId, composePolicyEnforced ? 1 : 0, hardenedDefaults ? 1 : 0, now, projectId);
  }).immediate();
  if (githubRepo !== existing.githubRepo && existing.primaryInstanceId !== null) {
    for (const instanceId of listInstanceIds(projectId)) {
      const current = requireInstance(instanceId);
      resetGithubTrackingIfChanged(db, instanceId, { github_repo: existing.githubRepo, desired_branch: current.desiredBranch }, githubRepo, current.desiredBranch);
    }
    moveWebhookIfRepoChanged(existing.primaryInstanceId, existing.githubRepo, githubRepo);
  }
  return { project: requireProject(projectId), organizationChanged: groupChanged || classificationChanged, groupChanged };
}

function listInstanceIds(projectId: number): number[] {
  return (getDatabase().prepare("SELECT id FROM project_instances WHERE project_id = ? ORDER BY id").all(projectId) as { id: number }[]).map((row) => row.id);
}

/** Updates the runtime settings of one instance. */
export function updateInstance(instanceId: number, input: UpdateInstanceInput, options: { compatibility?: "http" } = {}): UpdateInstanceResult {
  const db = getDatabase();
  const existing = requireInstance(instanceId);
  if (options.compatibility === "http") input = normalizeHttpInstanceUpdate(input);

  const name = input.name !== undefined ? parseInstanceName(input.name) : existing.instanceName;
  if (name.toLowerCase() !== existing.instanceName.toLowerCase() &&
    db.prepare("SELECT 1 FROM project_instances WHERE project_id = ? AND name = ? COLLATE NOCASE AND id <> ?").get(existing.projectId, name, instanceId)) {
    throw new ProjectAdminError(409, "Another instance of this project already has this name.");
  }
  const environment = input.environment !== undefined ? parseEnvironmentLabel(input.environment) : existing.classification?.environment ?? null;
  const internalPort = input.internalPort !== undefined ? parseOptionalPortForUpdate(input.internalPort) : existing.internalPort;
  const healthCheckEndpoint = input.healthCheckEndpoint !== undefined ? parseOptionalHealthEndpointForUpdate(input.healthCheckEndpoint) : existing.healthCheckEndpoint;
  const healthCheckDomainId = input.healthCheckDomainId !== undefined ? parseHealthCheckDomainId(input.healthCheckDomainId, instanceId) : existing.healthCheckDomainId;
  const healthCheckIntervalS = input.healthCheckIntervalS !== undefined ? parseHealthCheckInterval(input.healthCheckIntervalS, existing.healthCheckIntervalS) : existing.healthCheckIntervalS;
  const deployHealthGraceS = input.deployHealthGraceS !== undefined ? parseDeployHealthGrace(input.deployHealthGraceS) : existing.deployHealthGraceS;
  const autoRollbackUnhealthy = input.autoRollbackUnhealthy !== undefined ? parseBoolean(input.autoRollbackUnhealthy, "autoRollbackUnhealthy") : existing.autoRollbackUnhealthy;
  const legacyEmptyBranch = options.compatibility === "http" && typeof input.desiredBranch === "string" && input.desiredBranch.length > 0 && !input.desiredBranch.trim();
  const desiredBranch = legacyEmptyBranch ? "" : input.desiredBranch !== undefined ? parseOptionalBranch(input.desiredBranch, null) : existing.desiredBranch;
  const nginxExtraConfig = input.nginxExtraConfig !== undefined ? parseNginxExtraConfig(input.nginxExtraConfig) : existing.nginxExtraConfig;
  const nginxExtraBlocks = input.nginxExtraBlocks !== undefined ? parseNginxExtraBlocks(input.nginxExtraBlocks) : existing.nginxExtraBlocks;
  if (desiredBranch !== existing.desiredBranch && existing.sourceType === "upload") {
    throw new ProjectAdminError(409, "An uploaded project has no branch.");
  }
  ensurePortAvailable(internalPort, instanceId);

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE project_instances SET name = ?, environment = ?, internal_port = ?, health_check_endpoint = ?, health_check_domain_id = ?, health_check_interval_s = ?,
       deploy_health_grace_s = ?, auto_rollback_unhealthy = ?, desired_branch = ?, nginx_extra_config = ?, nginx_extra_blocks = ?, updated_at = ? WHERE id = ?`
  ).run(name, environment, internalPort, healthCheckEndpoint, healthCheckDomainId, healthCheckIntervalS, deployHealthGraceS, autoRollbackUnhealthy ? 1 : 0, desiredBranch, nginxExtraConfig, nginxExtraBlocks, now, instanceId);
  // A different branch makes the stored commit baseline the other branch's head; without the reset the next poll would deploy it as news.
  resetGithubTrackingIfChanged(db, instanceId, { github_repo: existing.githubRepo, desired_branch: existing.desiredBranch }, existing.githubRepo, desiredBranch);

  // An instance is routed through its legacy port or through at least one domain with a service and port, the same test the config writer applies.
  const routed = internalPort != null || !!db.prepare("SELECT 1 FROM project_domains WHERE instance_id = ? AND service IS NOT NULL AND service <> '' AND container_port IS NOT NULL LIMIT 1").get(instanceId);
  return {
    instance: requireInstance(instanceId),
    organizationChanged: (existing.classification?.environment ?? null) !== environment,
    nginxFieldsChanged: existing.internalPort !== internalPort ||
      (routed && (existing.nginxExtraConfig ?? null) !== nginxExtraConfig) ||
      (routed && (existing.nginxExtraBlocks ?? null) !== nginxExtraBlocks),
  };
}

export function parseEnvironmentLabel(value: unknown): string | null {
  if (value === null || value === "") return null;
  const parsed = splitClassification({ purpose: null, environment: value, tags: [] });
  return parsed.environment;
}

/** Preserve admitted HTTP inputs while both transports share validation and writes. */
function normalizeHttpInstanceUpdate(input: UpdateInstanceInput): UpdateInstanceInput {
  const normalized = { ...input };
  if (input.name !== undefined && (typeof input.name !== "string" || !input.name.trim())) delete normalized.name;
  if (typeof input.healthCheckIntervalS !== "number") delete normalized.healthCheckIntervalS;
  if (input.desiredBranch !== null && typeof input.desiredBranch !== "string") delete normalized.desiredBranch;
  for (const [field, limit] of [["nginxExtraConfig", 4000], ["nginxExtraBlocks", 8000]] as const) {
    const value = input[field];
    if (value === undefined || value === null || value === "") continue;
    if (typeof value !== "string" || !value.trim() || value.replace(/\r\n/g, "\n").trim().length > limit) {
      throw new ProjectAdminError(400, `${field} must be a string of at most ${limit} characters`);
    }
  }
  if (input.internalPort !== undefined && input.internalPort !== null && input.internalPort !== "" &&
    ((typeof input.internalPort !== "number" && typeof input.internalPort !== "string") || parsePort(input.internalPort) === null)) {
    throw new ProjectAdminError(400, "internalPort must be a TCP port from 1 to 65535");
  }
  if (input.healthCheckEndpoint !== undefined && input.healthCheckEndpoint !== null && input.healthCheckEndpoint !== "" && parseHealthCheckEndpoint(input.healthCheckEndpoint) === null) {
    throw new ProjectAdminError(400, "healthCheckEndpoint must be a relative path like /health");
  }
  return normalized;
}

export function setInstancePaused(instanceId: number, paused: boolean): InstanceContext {
  const db = getDatabase();
  const row = db.prepare("SELECT last_status, health_failures FROM project_instances WHERE id = ?").get(instanceId) as { last_status: string; health_failures: number } | undefined;
  if (!row) throw new ProjectAdminError(404, "Instance not found");

  const now = new Date().toISOString();
  db.prepare("UPDATE project_instances SET paused = ?, last_status = ?, health_failures = ?, updated_at = ? WHERE id = ?")
    .run(paused ? 1 : 0, paused ? "unknown" : row.last_status, paused ? 0 : row.health_failures, now, instanceId);
  return requireInstance(instanceId);
}

function parseProjectName(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ProjectAdminError(400, "name is required");
  }
  return value.trim().slice(0, 100);
}

function parseGithubRepo(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") return null;
  const normalized = value.trim()
    .replace(/^git@github\.com:/i, "")
    .replace(/^https?:\/\/github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/g, "");
  return GITHUB_REPO_RE.test(normalized) ? normalized : null;
}

function parseRequiredGithubRepo(value: unknown): string {
  const parsed = parseGithubRepo(value);
  if (!parsed) throw new ProjectAdminError(400, "githubRepo is required in 'owner/repo' format");
  return parsed;
}

function parseOptionalGithubRepoForUpdate(value: unknown): string | null {
  const parsed = parseGithubRepo(value);
  if (parsed === null && value !== null && value !== "") {
    throw new ProjectAdminError(400, "githubRepo must be in 'owner/repo' format or empty to clear");
  }
  return parsed;
}

function parseCredentialId(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function parseOptionalCredentialId(value: unknown, field: string): number | null {
  const parsed = parseCredentialId(value);
  if (value !== undefined && value !== null && value !== "" && parsed === null) {
    throw new ProjectAdminError(400, `${field} must be a positive integer`);
  }
  return parsed;
}

function parseNullableCredentialId(value: unknown, field: string): number | null {
  const parsed = parseCredentialId(value);
  if (value !== null && value !== "" && parsed === null) {
    throw new ProjectAdminError(400, `${field} must be a positive integer or null to clear`);
  }
  return parsed;
}

function parsePort(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : null;
}

function parseOptionalPortForCreate(value: unknown): number | null {
  const parsed = parsePort(value);
  if (value !== undefined && value !== null && value !== "" && parsed === null) {
    throw new ProjectAdminError(400, "internalPort must be a TCP port from 1 to 65535");
  }
  return parsed;
}

function parseOptionalPortForUpdate(value: unknown): number | null {
  const parsed = parsePort(value);
  if (value !== null && value !== "" && parsed === null) {
    throw new ProjectAdminError(400, "internalPort must be a TCP port from 1 to 65535 or null to clear");
  }
  return parsed;
}

function parseHealthCheckEndpoint(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  try {
    const parsed = new URL(`https://example.test${trimmed}`);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

function parseOptionalHealthEndpointForCreate(value: unknown): string | null {
  const parsed = parseHealthCheckEndpoint(value);
  if (value !== undefined && value !== null && value !== "" && parsed === null) {
    throw new ProjectAdminError(400, "healthCheckEndpoint must be a relative path like /health");
  }
  return parsed;
}

const NGINX_EXTRA_CONFIG_MAX_LENGTH = 4000;

function parseNginxExtraConfig(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new ProjectAdminError(400, "nginxExtraConfig must be a string");
  const normalized = value.replace(/\r\n/g, "\n").trim();
  if (normalized === "") return null;
  if (normalized.length > NGINX_EXTRA_CONFIG_MAX_LENGTH) {
    throw new ProjectAdminError(400, `nginxExtraConfig must be ${NGINX_EXTRA_CONFIG_MAX_LENGTH} characters or fewer`);
  }
  return normalized;
}

const NGINX_EXTRA_BLOCKS_MAX_LENGTH = 8000;

function parseNginxExtraBlocks(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new ProjectAdminError(400, "nginxExtraBlocks must be a string");
  const normalized = value.replace(/\r\n/g, "\n").trim();
  if (normalized === "") return null;
  if (normalized.length > NGINX_EXTRA_BLOCKS_MAX_LENGTH) {
    throw new ProjectAdminError(400, `nginxExtraBlocks must be ${NGINX_EXTRA_BLOCKS_MAX_LENGTH} characters or fewer`);
  }
  return normalized;
}

function parseOptionalHealthEndpointForUpdate(value: unknown): string | null {
  const parsed = parseHealthCheckEndpoint(value);
  if (value !== null && value !== "" && parsed === null) {
    throw new ProjectAdminError(400, "healthCheckEndpoint must be a relative path like /health or null to clear");
  }
  return parsed;
}

function parseHealthCheckDomainId(value: unknown, projectId: number): number | null {
  if (value === null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new ProjectAdminError(400, "healthCheckDomainId must be a positive integer or null");
  }
  if (!getProjectDomain(projectId, parsed)) {
    throw new ProjectAdminError(400, "Health check domain must belong to this project");
  }
  return parsed;
}

function parseHealthCheckInterval(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(parsed)) return fallback;
  // 0 checks only after a deploy. Anything shorter than the checker runs would be saved and never happen.
  return parsed < 1 ? 0 : Math.max(MIN_HEALTH_INTERVAL_S, Math.floor(parsed));
}

const MAX_DEPLOY_HEALTH_GRACE_S = 600;

export function parseDeployHealthGrace(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isInteger(parsed) || parsed < 5 || parsed > MAX_DEPLOY_HEALTH_GRACE_S) {
    throw new ProjectAdminError(400, `deployHealthGraceS must be a whole number of seconds between 5 and ${MAX_DEPLOY_HEALTH_GRACE_S}`);
  }
  return parsed;
}

export function parseBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw new ProjectAdminError(400, `${field} must be true or false`);
  return value;
}

function parseOptionalBranch(value: unknown, fallback: string | null): string | null {
  if (value === undefined) return fallback;
  if (value === null || value === "") return null;
  return typeof value === "string" ? value.trim().slice(0, 255) || null : fallback;
}

function ensureCredentialExists(credentialId: number | null): void {
  if (credentialId === null) return;
  if (!getDatabase().prepare("SELECT id FROM credentials WHERE id = ? AND type <> 'backblaze_b2'").get(credentialId)) {
    throw new ProjectAdminError(400, "Credential not found");
  }
}

function ensureGithubCredentialExists(credentialId: number | null): void {
  if (credentialId === null) return;
  if (!getDatabase().prepare("SELECT id FROM credentials WHERE id = ? AND type = 'github'").get(credentialId)) {
    throw new ProjectAdminError(400, "GitHub credential not found");
  }
}

function ensurePortAvailable(internalPort: number | null, exceptProjectId?: number): void {
  if (internalPort === null) return;
  const db = getDatabase();
  const existing = exceptProjectId === undefined
    ? db.prepare("SELECT id FROM project_instances WHERE internal_port = ?").get(internalPort)
    : db.prepare("SELECT id FROM project_instances WHERE internal_port = ? AND id <> ?").get(internalPort, exceptProjectId);
  if (existing) throw new ProjectAdminError(409, "internalPort is already used by another instance");

  const appNginx = getNginxAppConfig();
  if (appNginx.enabled && internalPort === appNginx.port) {
    throw new ProjectAdminError(409, `internalPort ${appNginx.port} is reserved for StackPort while app Nginx publishing is enabled`);
  }
}
