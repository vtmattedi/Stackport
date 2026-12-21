import { branchCheckoutConflict, hasBranchDeployments } from "./branchDeployments";
/* eslint-disable security/detect-object-injection -- keys come from a fixed list of project fields. */
import { getDatabase } from "../../config/database";
import { rowToCredential, type Credential, type CredentialRow } from "../credentials/types";
import { rowToProject, type Project, type ProjectRow } from "./types";
import { getNginxAppConfig } from "../ingress/nginx/appConfig";
import { addProjectDomain, getProjectDomain, ProjectDomainError } from "../ingress/domains";
import { resolveBaseHostname } from "../ingress/managedDomains";
import { resetGithubTrackingIfChanged } from "../automation/githubPolling";
import { moveWebhookIfRepoChanged } from "../automation/githubWebhooks";
import { encodeClassification } from "./classification";
import { slugify } from "./workspace";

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

export interface CreateProjectInput {
  groupName?: unknown;
  classification?: unknown;
  name?: unknown;
  internalPort?: unknown;
  healthCheckEndpoint?: unknown;
  healthCheckIntervalS?: unknown;
  githubRepo?: unknown;
  credentialId?: unknown;
  githubCredentialId?: unknown;
  domain?: unknown;
  autoDeployBranch?: unknown;
  useSsl?: unknown;
  sourceType?: unknown;
}

export interface UpdateProjectInput {
  groupName?: unknown;
  classification?: unknown;
  name?: unknown;
  internalPort?: unknown;
  healthCheckEndpoint?: unknown;
  healthCheckDomainId?: unknown;
  healthCheckIntervalS?: unknown;
  deployHealthGraceS?: unknown;
  autoRollbackUnhealthy?: unknown;
  githubRepo?: unknown;
  credentialId?: unknown;
  githubCredentialId?: unknown;
  autoDeployBranch?: unknown;
  nginxExtraConfig?: unknown;
  nginxExtraBlocks?: unknown;
}

export interface UpdateProjectResult {
  project: Project;
  nginxFieldsChanged: boolean;
  organizationChanged: boolean;
  groupChanged: boolean;
}

export function listProjects(): Project[] {
  const rows = getDatabase()
    .prepare("SELECT * FROM projects ORDER BY name ASC")
    .all() as ProjectRow[];
  return rows.map(rowToProject);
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

export function getProjectOrThrow(projectId: number): Project {
  const row = getDatabase().prepare("SELECT * FROM projects WHERE id = ?").get(projectId) as ProjectRow | undefined;
  if (!row) throw new ProjectAdminError(404, "Project not found");
  return rowToProject(row);
}

function parseSourceType(value: unknown): "github" | "upload" {
  return value === "upload" ? "upload" : "github";
}

export function createProject(input: CreateProjectInput): Project {
  const sourceType = parseSourceType(input.sourceType);
  const name = parseProjectName(input.name);
  const groupName = parseProjectGroupName(input.groupName);
  const classification = parseClassification(input.classification);
  const internalPort = parseOptionalPortForCreate(input.internalPort);
  const healthCheckEndpoint = parseOptionalHealthEndpointForCreate(input.healthCheckEndpoint);
  const healthCheckIntervalS = parseHealthCheckInterval(input.healthCheckIntervalS, 0);
  const githubRepo = sourceType === "upload" ? parseGithubRepo(input.githubRepo) : parseRequiredGithubRepo(input.githubRepo);
  const credentialId = parseOptionalCredentialId(input.credentialId, "credentialId");
  const githubCredentialId = sourceType === "upload" ? null : parseOptionalCredentialId(input.githubCredentialId, "githubCredentialId");
  const autoDeployBranch = parseOptionalBranch(input.autoDeployBranch, null);

  const db = getDatabase();
  return db.transaction(() => {
    ensureCredentialExists(credentialId);
    ensureGithubCredentialExists(githubCredentialId);
    ensurePortAvailable(internalPort);
    const now = new Date().toISOString();
    const result = db
      .prepare(
        `INSERT INTO projects
        (name, compose_slug, group_name, classification_json, internal_port, health_check_endpoint, health_check_interval_s, github_repo,
         credential_id, github_credential_id, auto_deploy_branch, source_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(name, slugify(name), groupName, classification, internalPort, healthCheckEndpoint, healthCheckIntervalS, githubRepo, credentialId, githubCredentialId, autoDeployBranch, sourceType, now, now);

    const projectId = Number(result.lastInsertRowid);
    db.prepare("UPDATE projects SET deploy_folder = ? WHERE id = ?").run(`${projectId}-${slugify(name)}`, projectId);
    // The initial domain and its project must either both persist or both roll back.
    // A new project is only routed to a base domain or to a subdomain of one (Settings > Domains).
    if (input.domain !== undefined && input.domain !== null && input.domain !== "") {
      try {
        const target = resolveBaseHostname(input.domain);
        addProjectDomain(projectId, target.hostname, true, "", null, { managedDomainId: target.managedDomainId, label: target.label });
      } catch (err) {
        if (err instanceof ProjectDomainError) throw new ProjectAdminError(err.statusCode, err.message);
        throw err;
      }
    }
    return getProjectOrThrow(projectId);
  }).immediate();
}

export function updateProject(projectId: number, input: UpdateProjectInput, options: { compatibility?: "http" } = {}): UpdateProjectResult {
  const db = getDatabase();
  const existing = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId) as ProjectRow | undefined;
  if (!existing) throw new ProjectAdminError(404, "Project not found");
  if (options.compatibility === "http") input = normalizeHttpProjectUpdate(input);

  const name = input.name !== undefined ? parseProjectName(input.name) : existing.name;
  const groupName = input.groupName !== undefined ? parseProjectGroupName(input.groupName) : existing.group_name;
  const classification = input.classification !== undefined ? parseClassification(input.classification) : existing.classification_json ?? null;
  const groupChanged = groupName !== existing.group_name;
  const classificationChanged = classification !== (existing.classification_json ?? null);
  if (existing.branch_parent_id && classificationChanged) {
    throw new ProjectAdminError(409, "Branch deployments inherit classification from their parent project.");
  }
  const internalPort = input.internalPort !== undefined
    ? parseOptionalPortForUpdate(input.internalPort)
    : existing.internal_port;
  const healthCheckEndpoint = input.healthCheckEndpoint !== undefined
    ? parseOptionalHealthEndpointForUpdate(input.healthCheckEndpoint)
    : existing.health_check_endpoint;
  const healthCheckDomainId = input.healthCheckDomainId !== undefined
    ? parseHealthCheckDomainId(input.healthCheckDomainId, projectId)
    : existing.health_check_domain_id;
  const healthCheckIntervalS = input.healthCheckIntervalS !== undefined
    ? parseHealthCheckInterval(input.healthCheckIntervalS, existing.health_check_interval_s)
    : existing.health_check_interval_s;
  const deployHealthGraceS = input.deployHealthGraceS !== undefined
    ? parseDeployHealthGrace(input.deployHealthGraceS)
    : existing.deploy_health_grace_s ?? 60;
  const autoRollbackUnhealthy = input.autoRollbackUnhealthy !== undefined
    ? parseBoolean(input.autoRollbackUnhealthy, "autoRollbackUnhealthy")
    : !!existing.auto_rollback_unhealthy;
  const githubRepo = input.githubRepo !== undefined
    ? parseOptionalGithubRepoForUpdate(input.githubRepo)
    : existing.github_repo;
  const credentialId = input.credentialId !== undefined
    ? parseNullableCredentialId(input.credentialId, "credentialId")
    : existing.credential_id;
  const githubCredentialId = input.githubCredentialId !== undefined
    ? parseNullableCredentialId(input.githubCredentialId, "githubCredentialId")
    : existing.github_credential_id;
  const legacyEmptyBranch = options.compatibility === "http" && typeof input.autoDeployBranch === "string" && input.autoDeployBranch.length > 0 && !input.autoDeployBranch.trim();
  const autoDeployBranch = legacyEmptyBranch
    ? ""
    : input.autoDeployBranch !== undefined
      ? parseOptionalBranch(input.autoDeployBranch, null)
      : existing.auto_deploy_branch ?? null;
  const nginxExtraConfig = input.nginxExtraConfig !== undefined
    ? parseNginxExtraConfig(input.nginxExtraConfig)
    : existing.nginx_extra_config ?? null;
  const nginxExtraBlocks = input.nginxExtraBlocks !== undefined
    ? parseNginxExtraBlocks(input.nginxExtraBlocks)
    : existing.nginx_extra_blocks ?? null;

  if (existing.branch_parent_id && (autoDeployBranch !== existing.auto_deploy_branch || githubRepo !== existing.github_repo)) {
    throw new ProjectAdminError(409, "A branch deployment keeps its repository and branch. Add another deployment to use a different branch.");
  }
  if (existing.branch_parent_id && groupChanged) {
    throw new ProjectAdminError(409, "Change the group on the primary project to move its branch deployments with it.");
  }
  if (existing.branch_parent_id && (githubCredentialId !== existing.github_credential_id || credentialId !== existing.credential_id)) {
    throw new ProjectAdminError(409, "Manage repository credentials on the primary project.");
  }
  if (githubRepo !== existing.github_repo && hasBranchDeployments(projectId)) {
    throw new ProjectAdminError(409, "Remove the branch deployments before changing this project's repository.");
  }
  if (autoDeployBranch !== existing.auto_deploy_branch) {
    const conflict = branchCheckoutConflict(rowToProject(existing), autoDeployBranch);
    if (conflict) throw new ProjectAdminError(409, conflict);
  }

  // A project bound to the App is bound to a repository id, so a new name here would leave the binding pointing at the
  // old repository: clones and webhooks would go to different places. It moves back to a token first.
  if (existing.github_auth_mode === "app" && (githubRepo ?? "").toLowerCase() !== (existing.github_repo ?? "").toLowerCase()) {
    throw new ProjectAdminError(409, "This project deploys through the GitHub App, which is bound to its repository. Move it back to a token (Project > Settings > GitHub access) before changing the repository.");
  }

  ensureCredentialExists(credentialId);
  ensureGithubCredentialExists(githubCredentialId);
  ensurePortAvailable(internalPort, projectId);

  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare(
      `UPDATE projects
       SET name = ?, compose_slug = COALESCE(compose_slug, ?), deploy_folder = COALESCE(deploy_folder, ?), group_name = ?, classification_json = ?, internal_port = ?, health_check_endpoint = ?, health_check_domain_id = ?, health_check_interval_s = ?,
           deploy_health_grace_s = ?, auto_rollback_unhealthy = ?,
           github_repo = ?, credential_id = ?, github_credential_id = ?,
           auto_deploy_branch = ?, nginx_extra_config = ?, nginx_extra_blocks = ?, updated_at = ?
       WHERE id = ?`
    ).run(name, slugify(existing.name), `${projectId}-${existing.compose_slug || slugify(existing.name)}`, groupName, classification, internalPort, healthCheckEndpoint, healthCheckDomainId, healthCheckIntervalS, deployHealthGraceS, autoRollbackUnhealthy ? 1 : 0, githubRepo, credentialId, githubCredentialId, autoDeployBranch, nginxExtraConfig, nginxExtraBlocks, now, projectId);
    if (classificationChanged) {
      db.prepare("UPDATE projects SET classification_json = ?, updated_at = ? WHERE branch_parent_id = ?").run(classification, now, projectId);
    }
    if (groupChanged || githubCredentialId !== existing.github_credential_id || credentialId !== existing.credential_id) {
      db.prepare("UPDATE projects SET group_name = ?, github_credential_id = ?, credential_id = ?, updated_at = ? WHERE branch_parent_id = ?")
        .run(groupName, githubCredentialId, credentialId, now, projectId);
    }
  }).immediate();
  resetGithubTrackingIfChanged(db, projectId, existing, githubRepo, autoDeployBranch);
  moveWebhookIfRepoChanged(projectId, existing.github_repo, githubRepo);

  // Routing changes (domain add/remove/ssl-toggle) go through the /projects/:id/domains
  // routes, which trigger their own nginx apply — this only covers fields that live on
  // the projects row itself.
  const routed = internalPort != null;
  return {
    project: getProjectOrThrow(projectId),
    organizationChanged: groupChanged || classificationChanged,
    groupChanged,
    nginxFieldsChanged: existing.internal_port !== internalPort ||
      (routed && (existing.nginx_extra_config ?? null) !== nginxExtraConfig) ||
      (routed && (existing.nginx_extra_blocks ?? null) !== nginxExtraBlocks),
  };
}

/** Preserve admitted HTTP inputs while both transports share validation and writes. */
function normalizeHttpProjectUpdate(input: UpdateProjectInput): UpdateProjectInput {
  const normalized = { ...input };
  if (typeof input.name !== "string" || !input.name.trim()) delete normalized.name;
  if (typeof input.healthCheckIntervalS !== "number") delete normalized.healthCheckIntervalS;
  if (input.autoDeployBranch !== null && typeof input.autoDeployBranch !== "string") delete normalized.autoDeployBranch;
  for (const field of ["credentialId", "githubCredentialId"] as const) {
    const value = input[field];
    if (value === undefined || value === null) continue;
    const id = typeof value === "number" ? value : Number.parseInt(String(value), 10);
    if (!Number.isInteger(id) || id <= 0) throw new ProjectAdminError(400, `${field} must be a positive integer or null to clear`);
    normalized[field] = id;
  }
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

export function setProjectPaused(projectId: number, paused: boolean): Project {
  const db = getDatabase();
  const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId) as ProjectRow | undefined;
  if (!row) throw new ProjectAdminError(404, "Project not found");

  const now = new Date().toISOString();
  db.prepare("UPDATE projects SET paused = ?, last_status = ?, updated_at = ? WHERE id = ?")
    .run(paused ? 1 : 0, paused ? "unknown" : row.last_status, now, projectId);
  return getProjectOrThrow(projectId);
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
  return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : fallback;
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
    ? db.prepare("SELECT id FROM projects WHERE internal_port = ?").get(internalPort)
    : db.prepare("SELECT id FROM projects WHERE internal_port = ? AND id <> ?").get(internalPort, exceptProjectId);
  if (existing) throw new ProjectAdminError(409, "internalPort is already used by another project");

  const appNginx = getNginxAppConfig();
  if (appNginx.enabled && internalPort === appNginx.port) {
    throw new ProjectAdminError(409, `internalPort ${appNginx.port} is reserved for StackPort while app Nginx publishing is enabled`);
  }
}
