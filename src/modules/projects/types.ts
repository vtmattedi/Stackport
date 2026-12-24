import { decodeClassification, type ProjectClassification } from "./classification";

export interface ProjectBranch {
  name: string;
  sha: string;
  commitMessage: string | null;
  commitAuthor: string | null;
  commitAt: string | null;
}

/** The logical application: the repository, who may see it and the policies every instance of it runs under. */
export interface ProjectRecord {
  id: number;
  name: string;
  sourceType: "github" | "upload";
  githubRepo: string | null;
  githubAuthMode: "app" | null;
  githubRepositoryId: number | null;
  githubInstallationId: number | null;
  credentialId: number | null;
  githubCredentialId: number | null;
  groupName: string | null;
  /** Purpose and tags. The environment is a property of each instance. */
  classification: { purpose: string | null; tags: string[] } | null;
  favorite: boolean;
  importPending: boolean;
  /** The permanent first instance. Null only for the instant between creating a project and its primary. */
  primaryInstanceId: number | null;
  /** Compose policy violations reject a deploy; off, they only warn. Applies to every instance. */
  composePolicyEnforced: boolean;
  /** Services get Stackport's hardened defaults. Applies to every instance. */
  hardenedDefaults: boolean;
  branches: ProjectBranch[];
  branchesFetchedAt: string | null;
  /** GitHub webhook state, shared by every instance whose trigger is "webhook". The secret never leaves the server here. */
  webhook: ProjectWebhookState | null;
  instanceCount: number;
  createdAt: string;
  updatedAt: string;
}

export type EnvMode = "independent" | "shared_primary";

/**
 * One independently managed runtime joined with the source and policy of the project it belongs to. This is how the deploy engine, the
 * poller and ingress see a workload: they are handed one instance and never loop over a project. It is read from two tables on every
 * lookup and never stored flat. `id` is the instance ID; the project's ID is `projectId`. The two are different namespaces.
 */
export interface InstanceContext {
  id: number;
  projectId: number;
  /** "<project>" for a primary, "<project> · <instance>" for a secondary. Use it wherever the operator reads a name. */
  name: string;
  projectName: string;
  instanceName: string;
  isPrimary: boolean;
  envMode: EnvMode;
  commentOnPullRequest: boolean;
  /** The branch this instance deploys from next. The running revision's branch is on its deployment. Null for uploads. */
  desiredBranch: string | null;
  /** The Compose project name and the key of every container, network and volume of this instance. Fixed at creation. */
  composeName: string;
  /** The checkout's folder under the deploy root. Fixed at creation. */
  deployFolder: string;
  groupName: string | null;
  classification: ProjectClassification | null;
  importPending: boolean;
  internalPort: number | null;
  healthCheckEndpoint: string | null;
  healthCheckDomainId: number | null;
  healthCheckIntervalS: number;
  /** How long a deploy waits for the health check to pass before calling it unhealthy. */
  deployHealthGraceS: number;
  /** Roll back automatically when a deploy fails its health check (opt-in). */
  autoRollbackUnhealthy: boolean;
  /** Project policy: services get Stackport's hardened defaults: no-new-privileges and default limits (S8). */
  hardenedDefaults: boolean;
  /** Project policy: resolved-config violations (S1) reject a deploy; off, they only warn (G2). */
  composePolicyEnforced: boolean;
  /** Bind mounts live in Stackport-owned directories (S2). Off until the migration copies the data. */
  volumesManaged: boolean;
  /** How the project reaches GitHub: through the GitHub App, or (null) with a token as before. */
  githubAuthMode: "app" | null;
  githubRepositoryId: number | null;
  githubInstallationId: number | null;
  /** What makes an App instance deploy: a push (default), a push once its checks pass, or a published release. */
  githubDeployOn: "push" | "ci" | "release";
  /** Routed services sit on a network of this instance's own instead of the shared ingress network (P7). */
  ingressIsolated: boolean;
  /** Network group: instances in the same one reach each other's chosen services (separate from groupName). */
  networkGroup: string | null;
  lastStatus: "up" | "down" | "unknown";
  lastResponseMs: number | null;
  lastCheckedAt: string | null;
  githubRepo: string | null;
  credentialId: number | null;
  githubCredentialId: number | null;
  paused: boolean;
  favorite: boolean;
  lastCommitSha: string | null;
  lastCommitMessage: string | null;
  lastCommitAuthor: string | null;
  lastCommitAt: string | null;
  branches: ProjectBranch[];
  branchesFetchedAt: string | null;
  /** How new commits on the desired branch reach this instance. */
  deployTrigger: DeployTrigger;
  /** A commit waiting for the instance's action slot; deployed when the running action ends. */
  pendingDeploySha: string | null;
  /** Last time the poller checked this instance's branch, and the error if that check failed. */
  githubCheckedAt: string | null;
  githubCheckError: string | null;
  webhook: ProjectWebhookState | null;
  sourceType: "github" | "upload";
  nginxExtraConfig: string | null;
  nginxExtraBlocks: string | null;
  composeFile: string | null;
  availableComposeFiles: string[];
  createdAt: string;
  updatedAt: string;
}

/** Checks do not run closer together than this. */
export const MIN_HEALTH_INTERVAL_S = 30;

export const DEPLOY_TRIGGERS = ["poller", "webhook", "manual"] as const;
export type DeployTrigger = (typeof DEPLOY_TRIGGERS)[number];

export function parseDeployTrigger(value: unknown): DeployTrigger {
  return (DEPLOY_TRIGGERS as readonly unknown[]).includes(value) ? (value as DeployTrigger) : "poller";
}

/** waiting: no signed delivery yet · verified: last signed delivery was handled · failing: GitHub reports errors or install failed */
export type HookStatus = "waiting" | "verified" | "failing";

export interface ProjectWebhookState {
  installedOnGithub: boolean;
  status: HookStatus;
  lastDeliveryAt: string | null;
}

function parseHookStatus(value: unknown): HookStatus {
  return value === "verified" || value === "failing" ? value : "waiting";
}

/** One row of INSTANCE_SELECT: the instance's own columns plus the columns it takes from its project. */
export interface InstanceRow {
  id: number;
  project_id: number;
  name: string;
  project_name: string;
  environment: string | null;
  desired_branch: string | null;
  deploy_folder: string;
  compose_name: string;
  env_mode: string;
  comment_on_pull_request: number;
  primary_instance_id: number | null;
  classification_json: string | null;
  group_name: string | null;
  import_pending: number;
  internal_port: number | null;
  health_check_url: string | null;
  health_check_endpoint: string | null;
  health_check_domain_id: number | null;
  health_check_interval_s: number;
  last_status: string;
  health_failures: number;
  last_response_ms: number | null;
  last_checked_at: string | null;
  github_repo: string | null;
  credential_id: number | null;
  github_credential_id: number | null;
  paused: number;
  favorite: number;
  last_commit_sha: string | null;
  last_commit_message: string | null;
  last_commit_author: string | null;
  last_commit_at: string | null;
  branches_json: string | null;
  branches_fetched_at: string | null;
  deploy_trigger: string | null;
  deploy_health_grace_s: number | null;
  auto_rollback_unhealthy: number | null;
  hardened_defaults: number | null;
  compose_policy_enforced: number | null;
  ingress_isolated: number | null;
  github_auth_mode: string | null;
  github_repository_id: number | null;
  github_installation_id: number | null;
  github_deploy_on: string | null;
  volumes_managed: number | null;
  network_group: string | null;
  pending_deploy_sha: string | null;
  github_checked_at: string | null;
  github_check_error: string | null;
  hook_public_id: string | null;
  hook_secret_enc: string | null;
  github_hook_id: number | null;
  hook_status: string | null;
  hook_last_delivery_at: string | null;
  source_type: string;
  nginx_extra_config: string | null;
  nginx_extra_blocks: string | null;
  compose_file: string | null;
  available_compose_files: string | null;
  created_at: string;
  updated_at: string;
}

/** The name an operator sees for an instance, as SQL over `project_instances i JOIN projects p`. */
export const INSTANCE_DISPLAY_NAME_SQL = "CASE WHEN p.primary_instance_id = i.id THEN p.name ELSE p.name || ' · ' || i.name END";
/** `SELECT id, name` of every instance, for lists keyed by instance ID. Append a WHERE or ORDER BY. */
export const INSTANCE_NAMES_SQL = `SELECT i.id AS id, ${INSTANCE_DISPLAY_NAME_SQL} AS name FROM project_instances i JOIN projects p ON p.id = i.project_id`;

/** Every instance joined with its project. Append `WHERE i.id = ?` (or `i.project_id = ?`). The instance's columns win on a clash. */
export const INSTANCE_SELECT = `
  SELECT i.*, p.name AS project_name, p.primary_instance_id, p.classification_json, p.group_name, p.import_pending, p.favorite,
         p.source_type, p.github_repo, p.credential_id, p.github_credential_id, p.github_auth_mode, p.github_repository_id,
         p.github_installation_id, p.compose_policy_enforced, p.hardened_defaults, p.branches_json, p.branches_fetched_at,
         p.hook_public_id, p.hook_secret_enc, p.github_hook_id, p.hook_status, p.hook_last_delivery_at
  FROM project_instances i JOIN projects p ON p.id = i.project_id`;

export function rowToInstance(row: InstanceRow): InstanceContext {
  const validStatus = ["up", "down", "unknown"];
  const projectClassification = decodeClassification(row.classification_json);
  const isPrimary = row.primary_instance_id === row.id;
  return {
    id: row.id,
    projectId: row.project_id,
    name: isPrimary ? row.project_name : `${row.project_name} · ${row.name}`,
    projectName: row.project_name,
    instanceName: row.name,
    isPrimary,
    envMode: row.env_mode === "shared_primary" ? "shared_primary" : "independent",
    commentOnPullRequest: row.comment_on_pull_request === 1,
    desiredBranch: row.desired_branch ?? null,
    composeName: row.compose_name,
    deployFolder: row.deploy_folder,
    groupName: row.group_name ?? null,
    classification: projectClassification || row.environment
      ? { purpose: projectClassification?.purpose ?? null, environment: row.environment ?? null, tags: projectClassification?.tags ?? [] }
      : null,
    importPending: row.import_pending === 1,
    internalPort: row.internal_port,
    healthCheckEndpoint: row.health_check_endpoint,
    healthCheckDomainId: row.health_check_domain_id,
    healthCheckIntervalS: row.health_check_interval_s,
    deployHealthGraceS: row.deploy_health_grace_s ?? 60,
    autoRollbackUnhealthy: !!row.auto_rollback_unhealthy,
    hardenedDefaults: row.hardened_defaults !== 0,
    githubAuthMode: row.github_auth_mode === "app" ? "app" : null,
    githubRepositoryId: row.github_repository_id ?? null,
    githubInstallationId: row.github_installation_id ?? null,
    githubDeployOn: row.github_deploy_on === "ci" || row.github_deploy_on === "release" ? row.github_deploy_on : "push",
    ingressIsolated: row.ingress_isolated === 1,
    composePolicyEnforced: row.compose_policy_enforced !== 0,
    volumesManaged: row.volumes_managed !== 0,
    networkGroup: row.network_group ?? null,
    lastStatus: (validStatus.includes(row.last_status) ? row.last_status : "unknown") as "up" | "down" | "unknown",
    lastResponseMs: row.last_response_ms,
    lastCheckedAt: row.last_checked_at,
    githubRepo: row.github_repo,
    credentialId: row.credential_id,
    githubCredentialId: row.github_credential_id,
    paused: !!row.paused,
    favorite: !!row.favorite,
    lastCommitSha: row.last_commit_sha ?? null,
    lastCommitMessage: row.last_commit_message ?? null,
    lastCommitAuthor: row.last_commit_author ?? null,
    lastCommitAt: row.last_commit_at ?? null,
    branches: parseBranchesJson(row.branches_json),
    branchesFetchedAt: row.branches_fetched_at ?? null,
    deployTrigger: parseDeployTrigger(row.deploy_trigger),
    pendingDeploySha: row.pending_deploy_sha ?? null,
    githubCheckedAt: row.github_checked_at ?? null,
    githubCheckError: row.github_check_error ?? null,
    webhook: webhookState(row),
    sourceType: row.source_type === "upload" ? "upload" : "github",
    nginxExtraConfig: row.nginx_extra_config ?? null,
    nginxExtraBlocks: row.nginx_extra_blocks ?? null,
    composeFile: row.compose_file ?? null,
    availableComposeFiles: parseStringArrayJson(row.available_compose_files),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface ProjectRow {
  id: number;
  name: string;
  source_type: string;
  github_repo: string | null;
  github_repository_id: number | null;
  github_installation_id: number | null;
  github_auth_mode: string | null;
  credential_id: number | null;
  github_credential_id: number | null;
  group_name: string | null;
  classification_json: string | null;
  favorite: number;
  import_pending: number;
  primary_instance_id: number | null;
  compose_policy_enforced: number;
  hardened_defaults: number;
  branches_json: string | null;
  branches_fetched_at: string | null;
  hook_public_id: string | null;
  hook_secret_enc: string | null;
  github_hook_id: number | null;
  hook_status: string | null;
  hook_last_delivery_at: string | null;
  created_at: string;
  updated_at: string;
}

export function rowToProjectRecord(row: ProjectRow, instanceCount: number): ProjectRecord {
  const classification = decodeClassification(row.classification_json);
  return {
    id: row.id,
    name: row.name,
    sourceType: row.source_type === "upload" ? "upload" : "github",
    githubRepo: row.github_repo,
    githubAuthMode: row.github_auth_mode === "app" ? "app" : null,
    githubRepositoryId: row.github_repository_id ?? null,
    githubInstallationId: row.github_installation_id ?? null,
    credentialId: row.credential_id,
    githubCredentialId: row.github_credential_id,
    groupName: row.group_name ?? null,
    classification: classification ? { purpose: classification.purpose, tags: classification.tags } : null,
    favorite: !!row.favorite,
    importPending: row.import_pending === 1,
    primaryInstanceId: row.primary_instance_id ?? null,
    composePolicyEnforced: row.compose_policy_enforced !== 0,
    hardenedDefaults: row.hardened_defaults !== 0,
    branches: parseBranchesJson(row.branches_json),
    branchesFetchedAt: row.branches_fetched_at ?? null,
    webhook: webhookState(row),
    instanceCount,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function webhookState(row: Pick<ProjectRow, "hook_public_id" | "github_hook_id" | "hook_status" | "hook_last_delivery_at">): ProjectWebhookState | null {
  return row.hook_public_id
    ? { installedOnGithub: row.github_hook_id != null, status: parseHookStatus(row.hook_status), lastDeliveryAt: row.hook_last_delivery_at ?? null }
    : null;
}

function parseBranchesJson(json: string | null): ProjectBranch[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed as ProjectBranch[];
  } catch {
    return [];
  }
}

function parseStringArrayJson(json: string | null): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}
