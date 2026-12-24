export interface PasskeyInfo {
  id: number;
  name: string;
  rpId: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface PasskeySettings {
  scope: { origin: string; rpId: string } | null;
  passkeys: PasskeyInfo[];
}

export type DeployTrigger = "poller" | "webhook" | "manual";

export interface ProjectClassification {
  purpose: string | null;
  environment: string | null;
  tags: string[];
}

export interface ProjectWebhookState {
  installedOnGithub: boolean;
  /** waiting: no signed delivery yet · verified: last delivery handled · failing: the safety check found a push the hook missed */
  status: "waiting" | "verified" | "failing";
  lastDeliveryAt: string | null;
}

export interface HookDelivery {
  id: number;
  deliveryId: string;
  event: string;
  ref: string | null;
  sha: string | null;
  outcome: string;
  detail: string | null;
  receivedAt: string;
}

export interface ProjectWebhookInfo {
  available: boolean;
  unavailableReason: string | null;
  details: { url: string | null; secret: string | null; githubHookId: number | null; deliveries: HookDelivery[] } | null;
}

export interface DeployTriggerResult {
  project: Instance;
  installError?: string | null;
  warning?: string | null;
}

/**
 * One instance: the unit that runs, deploys and has its own checkout, Compose stack, domains and env. Its project's
 * name, group, repository binding and security policy are carried alongside, so a page that works on one instance
 * has everything in one object. `id` is the instance ID; the project's is `projectId`.
 */
export interface Instance {
  /** The project this instance belongs to. */
  projectId: number;
  /** The project's name, the same for every instance. `name` is what the operator reads for this instance. */
  projectName: string;
  /** The instance's own name, unique within its project. */
  instanceName: string;
  /** The permanent first instance of its project. It cannot be deleted or promoted away. */
  isPrimary: boolean;
  /** independent: its own env files. shared_primary: reads the primary instance's env files live, read-only. Secondary instances only. */
  envMode: EnvMode;
  /** Post the instance's URL to its pull request once it is live. */
  commentOnPullRequest: boolean;
  groupName: string | null;
  /** The checkout folder under the deploy root. Fixed at creation, so it does not change when anything is renamed. */
  deployFolder?: string | null;
  /** The Docker Compose project name of this instance (its containers, networks and volumes). Fixed at creation. */
  composeName: string;
  classification?: ProjectClassification | null;
  importPending?: boolean;
  id: number;
  name: string;
  internalPort: number | null;
  healthCheckEndpoint: string | null;
  healthCheckDomainId: number | null;
  healthCheckIntervalS: number;
  /** Seconds a deploy waits for the health check to pass before it counts as unhealthy. */
  deployHealthGraceS: number;
  /** Roll back automatically when a deploy fails its health check. */
  autoRollbackUnhealthy: boolean;
  /** Services get Stackport's hardened defaults: no-new-privileges and default limits. */
  hardenedDefaults: boolean;
  /** How this project reaches GitHub: through the GitHub App, or (null) with a token. */
  githubAuthMode: "app" | null;
  githubRepositoryId: number | null;
  githubInstallationId: number | null;
  /** What makes an App project deploy: a push (default), a push once its checks pass, or a published release. */
  githubDeployOn: "push" | "ci" | "release";
  /** Routed services sit on a network of this project's own instead of the shared ingress network. */
  ingressIsolated: boolean;
  /** Resolved-config policy violations reject a deploy; off, they only warn. */
  composePolicyEnforced: boolean;
  /** Bind mounts live in Stackport-owned directories. */
  volumesManaged: boolean;
  /** Projects in the same network group reach each other's chosen services. */
  networkGroup: string | null;
  lastStatus: "up" | "down" | "unknown";
  lastResponseMs: number | null;
  lastCheckedAt: string | null;
  githubRepo: string | null;
  credentialId: number | null;
  githubCredentialId: number | null;
  paused: boolean;
  favorite: boolean;
  desiredBranch: string | null;
  lastCommitSha: string | null;
  lastCommitMessage: string | null;
  lastCommitAuthor: string | null;
  lastCommitAt: string | null;
  branches: GitHubBranch[];
  branchesFetchedAt: string | null;
  /** How new commits on the auto-deploy branch reach this project. */
  deployTrigger: DeployTrigger;
  /** A commit waiting for the running action to end before it deploys. */
  pendingDeploySha: string | null;
  githubCheckedAt: string | null;
  githubCheckError: string | null;
  webhook: ProjectWebhookState | null;
  sourceType: "github" | "upload";
  nginxExtraConfig: string | null;
  nginxExtraBlocks: string | null;
  composeFile: string | null;
  availableComposeFiles: string[];
  /** Only populated by the list (GET /projects) and single (GET /projects/:id) reads —
   *  other project-mutating responses don't attach it. Use `project.domains ?? []`. */
  domains?: ProjectDomain[];
  createdAt: string;
  updatedAt: string;
}

export type EnvMode = "independent" | "shared_primary";

/** A project with every instance it has. Returned by GET /projects and pushed on the `projects` live channel. */
export interface ProjectView {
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
  /** Purpose and tags. The environment belongs to each instance. */
  classification: ProjectClassification | null;
  favorite: boolean;
  importPending: boolean;
  primaryInstanceId: number | null;
  /** Policy for every instance: resolved-config violations reject a deploy. */
  composePolicyEnforced: boolean;
  /** Policy for every instance: services get hardened defaults. */
  hardenedDefaults: boolean;
  branches: GitHubBranch[];
  branchesFetchedAt: string | null;
  webhook: ProjectWebhookState | null;
  instanceCount: number;
  instances: Instance[];
  createdAt: string;
  updatedAt: string;
}

/** An instance's own settings. Project-wide settings go through updateProject. */
export interface UpdateInstanceInput {
  /** The instance's name, unique within its project. */
  name?: string;
  environment?: string | null;
  desiredBranch?: string | null;
  internalPort?: number | null;
  healthCheckEndpoint?: string | null;
  healthCheckDomainId?: number | null;
  healthCheckIntervalS?: number;
  deployHealthGraceS?: number;
  autoRollbackUnhealthy?: boolean;
  nginxExtraConfig?: string | null;
  nginxExtraBlocks?: string | null;
}

export interface CreateInstanceInput {
  branch: string;
  /** Defaults to the branch. */
  name?: string;
  environment?: string | null;
  envMode?: EnvMode;
  deployTrigger?: DeployTrigger;
  /** Reserve a URL from the default base domain. Without it the instance has no URL. */
  generateHostname?: boolean;
  commentOnPullRequest?: boolean;
}

export interface OrganizationBatchInput {
  targets: { id: number; expected: { groupName: string | null; classification: ProjectClassification | null } }[];
  changes: { groupName?: string | null; purpose?: string | null; tags?: { add?: string[]; remove?: string[] } };
}

export interface OrganizationBatchResult {
  updated: { id: number; fields: string[] }[];
  unchanged: number[];
}

export interface ProjectDomain {
  id: number;
  projectId: number;
  domain: string;
  useSsl: boolean;
  service: string;
  containerPort: number | null;
  /** The managed base domain and label this hostname was made from; null for an unmanaged hostname. */
  managedDomainId: number | null;
  /** `@` for the bare domain, otherwise the label in front of the base domain. */
  label: string | null;
  /** A `www.` hostname that is the canonical name: the bare domain redirects to it. */
  redirectApex: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ProxyProtocol = "off" | "v1" | "v2";

export interface TcpExposure {
  id: number;
  projectId: number;
  publicPort: number;
  service: string;
  containerPort: number;
  lastError: string | null;
  proxyProtocol: ProxyProtocol;
  proxyAddress: string | null;
  backendTrust: "not-applicable" | "unverified";
  listener?: "bound" | "unavailable" | "unknown";
  backendReachable?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CertificateConsumer {
  service: string;
  target: string;
  gid: number;
}

export interface ProjectCertificate {
  id: number;
  hostname: string;
  consumers: CertificateConsumer[];
  issued: boolean;
  published: boolean;
  mounted: boolean | null;
  removing: boolean;
  expiresAt: string | null;
  fingerprint: string | null;
  issueError: string | null;
  deliveryError: string | null;
}

export interface ComposeEnvFileRef {
  path: string;
  required: boolean;
  services: string[];
  /** The file is already on disk (committed to the repo or uploaded). */
  existsInSource: boolean;
}

export interface ComposeIngressTarget {
  service: string;
  containerPort: number;
}

export interface GitHubPollerConfig {
  enabled: boolean;
  credentialId: number | null;
  pollIntervalS: number;
  lastPolledAt: string | null;
  lastError: string | null;
  lastPollOutput: string | null;
  webhookSafetyCheck: boolean;
  /** https://<domain> when Stackport can receive GitHub webhooks, else null with a reason. */
  webhookBaseUrl: string | null;
  webhookUnavailableReason: string | null;
  updatedAt: string | null;
}

export interface GitHubBranch {
  name: string;
  sha: string;
  commitMessage: string | null;
  commitAuthor: string | null;
  commitAt: string | null;
}

/** One deploy-type action (deploy, rollback, recreate, ...) from the server's action log. */
export interface ProjectDeploy {
  id: string;
  projectId: number;
  kind: string;
  commitSha: string | null;
  commitMessage: string | null;
  commitAuthor: string | null;
  branch: string | null;
  triggeredBy: "manual" | "auto" | "webhook";
  status: "running" | "success" | "failed" | "cancelled" | "interrupted";
  createdAt: string;
  completedAt: string | null;
  /** Whether its output is still stored (retention deletes it after a while). */
  hasLog: boolean;
}

/** Phase 1.7 — a revision/snapshot record (not the same as ProjectDeploy above,
 *  which is an auto-deploy metrics log). Backs rollback: each row is a deploy
 *  attempt with enough stored state (commit + resolved compose file) to restore
 *  exactly what was running, not just a status/timestamp. */
export interface ProjectDeploymentRevision {
  id: number;
  projectId: number;
  commitSha: string | null;
  branch: string | null;
  composeFileName: string | null;
  status: "active" | "failed" | "superseded";
  triggeredBy: string;
  blockedReason: string | null;
  createdAt: string;
  /** Set when a rollback moved away from this revision; Roll back skips it by default. */
  rolledBackAt: string | null;
  /** Set when the post-deploy health check didn't pass in time; the revision still runs. */
  healthFailedAt: string | null;
}

export interface EnvVariable {
  key: string;
  value: string;
}

/** A variable the Compose file interpolates, and where the project defines it. */
export interface ComposeVariableStatus {
  name: string;
  hasDefault: boolean;
  required: boolean;
  definedIn: "managed" | "repository" | null;
}

export interface ProjectEnvFile {
  id: number;
  projectId: number;
  relativePath: string;
  variables: EnvVariable[];
  /** The stored values cannot be decrypted; `variables` is empty but the file is not. */
  unreadable?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectDeployResult {
  ok: boolean;
  projectId: number;
  repoPath: string;
  output: string;
  action: "build" | "deploy" | "stop" | "stop-purge" | "pull" | "compose" | "recreate" | "force-rebuild" | "redeploy-service" | "drop-volumes";
}

export interface ComposeFileContent {
  fileName: string;
  content: string;
}

export interface ProjectRepoFolderScanProject {
  projectId: number;
  name: string;
  githubRepo: string | null;
  expectedFolder: string;
  expectedPath: string;
}

export interface ProjectRepoFolderScanFolder {
  folder: string;
  path: string;
  projectId: number | null;
  projectName: string | null;
  githubRepo: string | null;
  expectedFolder: string | null;
  status: "matched" | "name-mismatch" | "no-project" | "unparseable";
  hasCompose: boolean;
}

export interface ProjectRepoFolderScanResult {
  deployRoot: string;
  folders: ProjectRepoFolderScanFolder[];
  missingProjectFolders: ProjectRepoFolderScanProject[];
  orphanFolders: ProjectRepoFolderScanFolder[];
  nameMismatches: ProjectRepoFolderScanFolder[];
}

export interface ProjectUpdateEvent {
  projectId: number;
  project: Instance;
  ok: boolean;
  output: string;
}

export interface ProjectBranchesResult {
  branches: GitHubBranch[];
  desiredBranch: string | null;
  fetchedAt: string | null;
}

/** Build progress for a project's running action — arrives only when the build
 *  progress estimate actually changes, not on every raw output chunk. No log/message
 *  field; on `done`, fetch the final ActionRecord (GET /projects/:id/actions) once
 *  for the full success/fail detail. */
export interface ProjectBuildProgressEvent {
  projectId: number;
  phase: BuildPhase;
  progress: number;
  /** The estimator's percentage (0 to 95 while running) and time left; absent on events that come straight from the output parser. */
  percent?: number;
  etaSeconds?: number | null;
  done?: boolean;
  ok?: boolean;
}

export interface ShellStartPayload {
  containerId: string;
  cols: number;
  rows: number;
}

export type ShellStartAck = { ok: true; sessionId: string } | { ok: false; error: string };

export interface ShellInputPayload {
  sessionId: string;
  data: string;
}

export interface ShellStopPayload {
  sessionId: string;
}

export interface ShellDataEvent {
  sessionId: string;
  chunk: string;
}

export interface ShellExitEvent {
  sessionId: string;
  code: number | null;
  signal: string | null;
}

export interface LogsStartPayload {
  containerId: string;
}

export type LogsStartAck = { ok: true; sessionId: string } | { ok: false; error: string };

export interface LogsStopPayload {
  sessionId: string;
}

export interface LogsDataEvent {
  sessionId: string;
  chunk: string;
}

export interface LogsExitEvent {
  sessionId: string;
  code: number | null;
  signal: string | null;
}

export type ActionStatus = "running" | "success" | "failed";

export type BuildPhase = "preparing" | "pulling" | "building" | "deploying" | "starting";

export interface ActionRecord {
  id: string;
  key: string;
  kind: string;
  projectId?: number;
  meta?: Record<string, unknown>;
  status: ActionStatus;
  ok: boolean | null;
  startedAt: string;
  completedAt: string | null;
  log: string;
  /** Best-effort build-progress estimate — only populated for actions that run
   *  docker compose; null for everything else (nginx apply, certbot, docker prune,
   *  a bare git pull with no build step). */
  phase: BuildPhase | null;
  progress: number | null;
  /** The server's estimate of how far along it is, kept current by `action:progress` events; absent until there is one. */
  estimate?: ProgressEstimate;
}

/** How far along a running action is, and what that rests on: `steps` (a build's "step n of m"), `phase` (where the build is) or `time` (how long earlier runs took). */
export interface ProgressEstimate {
  /** 0 to 95 while running. */
  percent: number | null;
  etaSeconds: number | null;
  basis: "steps" | "phase" | "time" | null;
}

/** Socket event `action:progress`: the estimate for one running action, sent when it changes. */
export interface ActionProgressEvent {
  id: string;
  key: string;
  projectId: number | null;
  percent: number;
  etaSeconds: number | null;
  basis: "steps" | "phase" | "time";
}

/** An action without its log, as the server sends it on start and finish. */
export type ActionSummary = Omit<ActionRecord, "log">;

/** A batch of an action's output (socket event action:output). `reset` replaces
 *  everything before it: sent when the requested chunks are no longer in memory. */
export interface ActionOutputEvent {
  id: string;
  chunks: { seq: number; data: string }[];
  reset?: string;
  nextSeq: number;
  done: boolean;
}

export interface ActionStartResponse {
  ok: boolean;
  started: boolean;
  action: ActionRecord | null;
  error?: string;
}

export interface ProjectActionsSnapshot {
  repo: ActionRecord | null;
  /** One entry per domain currently being (or having just finished) SSL-issued —
   *  each record's meta.domainId identifies which project_domains row it's for. */
  ssl: ActionRecord[];
}

export interface SystemActionsSnapshot {
  nginx: ActionRecord | null;
  certbot: ActionRecord[];
  docker: ActionRecord | null;
}


export interface Credential {
  id: number;
  type: string;
  alias: string;
  username: string | null;
  headerName: string | null;
  isDefault: boolean;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CredentialUse {
  kind: "project" | "email" | "poller" | "hostinger" | "backup" | "webhook";
  name: string;
  projectId: number | null;
}

export interface VaultCredential extends Credential {
  uses: CredentialUse[];
}

export interface AuditEntry {
  ts: string;
  actor: string;
  action: string;
  target: string;
  result: "ok" | "fail";
  meta?: Record<string, unknown>;
}

export type ActivityKind = "deploy" | "change" | "sign-in";
export interface ActivityItem {
  id: string;
  at: string;
  kind: ActivityKind;
  subject: string;
  /** Reads after the subject: "variables changed". */
  text: string;
  /** null while it runs. */
  ok: boolean | null;
  actor: string | null;
  trigger: string | null;
  instanceId: number | null;
  action: string;
  target: string | null;
  runId: string | null;
  durationS: number | null;
  commit: { sha: string | null; message: string | null; branch: string | null } | null;
  meta: Record<string, unknown> | null;
}
export interface ActivityPage { items: ActivityItem[]; next: string | null }

export interface AuditLogQuery {
  q?: string;
  actor?: string;
  action?: string;
  target?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface AuditLogResult {
  entries: AuditEntry[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ContainerStats {
  cpu: string;
  mem: string;
  memPerc: string;
  netIO: string;
  blockIO: string;
}

export interface ContainerInfo {
  id: string;
  name: string;
  service: string | null;
  image: string;
  state: string;
  status: string;
  ports: string;
  /** True when the Compose service has com.stackport.health.ignore=true. */
  healthCheckIgnored: boolean;
  stats: ContainerStats | null;
}

export interface ComposeStack {
  name: string;
  status: string;
  configFiles: string[];
  containers: ContainerInfo[];
}

export interface DockerDiskUsageEntry {
  type: string;
  totalCount: string;
  active: string;
  size: string;
  reclaimable: string;
}

/** A tool the MCP endpoint offers (Settings > API, MCP and live status > Tools). */
export interface McpToolInfo {
  name: string;
  title: string;
  description: string;
  scope: "read" | "write" | "logs" | "action_logs" | "dns_read" | "dns_write";
  destructive: boolean;
  twoStep: boolean;
  parameters: { name: string; type: string; required: boolean; description: string }[];
}

/** A base domain Stackport manages. Hostnames are a label on one of them, or the bare domain itself. */
export interface ManagedDomain {
  id: number;
  name: string;
  isDefault: boolean;
  hostnameCount: number;
  createdAt: string;
}

export interface HostnameOverview {
  id: number;
  projectId: number;
  instanceId: number;
  projectName: string;
  instanceName: string;
  isPrimary: boolean;
  domain: string;
  baseDomain: string | null;
  label: string | null;
  /** The other name that redirects to this hostname (www for a bare domain, or the bare domain behind a canonical www). */
  alsoAnswers: string | null;
  service: string;
  containerPort: number | null;
  useSsl: boolean;
  certificate: { status: string; expiresAt: string | null } | null;
}

/** The outcome of renaming a hostname. */
/** Settings > Git: the App this instance registered, and what it can reach. */
export interface GithubAppInfo {
  appId: number;
  slug: string;
  name: string;
  ownerLogin: string;
  ownerType: string;
  isPublic: boolean;
  htmlUrl: string;
  /** The origin the App's URLs were registered with. */
  registeredOrigin: string;
  modules: string[];
}

export interface GithubInstallation {
  installationId: number;
  accountLogin: string;
  accountType: string;
  status: "unlinked" | "linked" | "suspended" | "removed";
  repositoryCount: number;
}

export interface GithubSettings {
  preflight: { ok: boolean; origin: string | null; problems: string[] };
  modules: string[];
  app: GithubAppInfo | null;
  /** The saved domain no longer matches the one the App was registered with. */
  domainDrift: boolean;
  installations: GithubInstallation[];
}

/** What a branch of a repository holds before it is cloned (GET /github-app/repositories/:id/inspect). */
export interface GithubRepositoryInspection {
  composeFiles: string[];
  /** Names only, from .env.example; values are never read. */
  envVariableNames: string[];
  /** GitHub cut the file list short, so more Compose files may exist than are listed. */
  truncated: boolean;
}

export interface GithubDelivery {
  deliveryId: string;
  event: string;
  action: string | null;
  installationId: number | null;
  repository: string | null;
  ref: string | null;
  status: "received" | "processed" | "ignored" | "failed";
  attempts: number;
  receivedAt: string;
  processedAt: string | null;
  /** What was done, or why it was ignored or failed. */
  detail: string | null;
}

export interface GithubScanEntry {
  repositoryId: number;
  fullName: string;
  defaultBranch: string | null;
  isPrivate: boolean;
  archived: boolean;
  composeFiles: string[];
  importedAs: { id: number; name: string } | null;
  note: string | null;
}

export interface GithubImportOutcome {
  repositoryId: number;
  fullName: string | null;
  status: "created" | "skipped";
  reason?: string;
  project?: { id: number; name: string };
}

export interface GithubManifestStart {
  registrationUrl: string;
  manifest: Record<string, unknown>;
  urls: { origin: string; webhook: string; redirect: string };
}

/** The outcome of switching a project onto its own network, or back. */
export interface IngressIsolationResult {
  ok: boolean;
  cleanupPending?: boolean;
  isolated: boolean;
  /** What was done, in order. */
  steps: string[];
  /** Why it stopped, when it did. */
  reason?: string;
}

/** Whether nginx can reach a project's routed services. */
export interface IngressHealth {
  projectId: number;
  status: "ok" | "degraded" | "down" | "no-routes" | "nginx-unavailable";
  summary: string;
  /** The project has a network of its own instead of the shared ingress network. */
  isolated: boolean;
  nginx: { running: boolean; onSharedNetwork: boolean };
  routes: { domain: string; service: string; port: number; alias: string; reachable: boolean; failure: string | null; detail: string }[];
}

/** How many more Docker networks fit in the daemon's address pools. */
export interface NetworkHeadroom {
  capacity: number;
  used: number;
  free: number;
  level: "ok" | "warning" | "critical";
  /** False when the daemon's pools could not be read and Docker's stock ones were assumed. */
  poolsKnown: boolean;
  /** The address pools Docker hands networks out of. */
  pools: { base: string; size: number }[];
  advice: string | null;
}

/** What the host will do (Server > Updates and power): a reboot at a time, or nothing because the last request was a cancel. */
export interface HostSchedule {
  state: "scheduled" | "cancelled" | "unknown";
  at: number | null;
  rebootAt: number | null;
  by: string | null;
}

/** The last request the host refused or could not carry out. */
export interface HostError {
  state: "rejected" | "failed";
  at: number | null;
  detail: string | null;
}

export interface PowerState {
  available: boolean;
  unavailableReason: string | null;
  prerequisites?: { signingKey: boolean; hostSetup: boolean };
  requestPending: boolean;
  /** A request file is still there, older than the host would accept: the host is not picking requests up. */
  requestStale: boolean;
  schedule: HostSchedule | null;
  lastError: HostError | null;
  rebootScheduled: boolean;
}

export interface PowerPreflight {
  runningActions: { id: string; kind: string; key: string; startedAt: string }[];
  runningContainers: number;
  containersWithoutRestart: string[];
  dockerRead: boolean;
}

export type NetworkOwnerKind = "docker" | "stackport" | "project" | "group" | "isolated" | "legacy" | "other";

/** One Docker network, with who owns it and what it takes from the address pool (Server > Network). */
export interface DockerNetworkInfo {
  id: string;
  name: string;
  driver: string;
  scope: string;
  internal: boolean;
  subnets: string[];
  gateways: string[];
  slices: number;
  containers: { id: string; name: string }[];
  owner: { kind: NetworkOwnerKind; label: string; projectId: number | null };
  createdAt: string | null;
  madeByCompose: boolean;
  /** Why it cannot be removed from the page, or null when it can. */
  removalBlocker: string | null;
}

export interface NetworkRemoval { name: string; removed: boolean; reason: string | null }

export interface NetworkOverview {
  networks: DockerNetworkInfo[];
  headroom: NetworkHeadroom;
}

/** Which 1.3 protections a project has; the Settings view lists the ones missing any. */
export interface ProjectEnforcement {
  /** The instance. */
  id: number;
  projectId: number;
  name: string;
  composePolicyEnforced: boolean;
  volumesManaged: boolean;
  hardenedDefaults: boolean;
}

export interface HardeningDefaults {
  /** Process limit per service; 0 means no default. */
  pidsLimit: number;
  /** Memory limit per service in megabytes; 0 means no default. */
  memoryMb: number;
}

export interface DockerStorageThresholds {
  warningFreeBytes: number;
  warningFreePct: number;
  criticalFreeBytes: number;
  criticalFreePct: number;
}

export interface DockerStorageStatus {
  state: "normal" | "warning" | "critical" | "unknown";
  freeBytes: number | null;
  totalBytes: number | null;
  freePct: number | null;
  thresholds: DockerStorageThresholds;
}

export interface DockerData {
  available: boolean;
  reason?: string;
  version?: string;
  stacks: ComposeStack[];
  standalone: ContainerInfo[];
  diskUsage: DockerDiskUsageEntry[];
  storage: DockerStorageStatus;
}

export interface NginxData {
  available: boolean;
  reason?: string;
  version?: string;
  active?: boolean;
  configTest?: { ok: boolean; output: string };
  layer?: NginxLayerStatus;
}

export interface NginxLayerStatus {
  mode: "real";
  rootPath: string;
  targetPath: string;
  generalTemplatePath: string;
  projectTemplatePath: string;
  fixedBlockPath: string;
  domainTemplatePath: string;
  backupDir: string;
  exists: boolean;
  failedConfigExists: boolean;
  sizeBytes: number | null;
  domains: string[];
  domainList: string[];
  subdomainList: string[];
  routes: NginxRouteSummary[];
  backupCount: number;
  app: NginxAppConfig;
  lastOperation: {
    ok: boolean;
    mode: "real";
    targetPath: string;
    backupPath: string | null;
    restored: boolean;
    output: string;
    updatedAt: string;
    restartCount: number;
  } | null;
}

export interface NginxAppConfig {
  enabled: boolean;
  domain: string;
  port: number;
  useSsl: boolean;
}

export interface NginxRouteSummary {
  project: string;
  domain: string;
  service: string;
  port: number;
}

export interface SystemData {
  docker: DockerData;
  nginx: NginxData;
  certbot: CertbotData;
  version: AppVersionInfo | null;
}

export interface CommitInfo {
  sha: string;
  shortSha: string;
  date: string | null;
  message: string;
}

/** One version for the whole app: the client and API ship in the same image. */
export interface AppVersionInfo {
  version: string;
  commit: CommitInfo | null;
}

export interface ComposeActionResult {
  ok: boolean;
  output: string;
}

export interface DockerContainerLogsResult {
  ok: boolean;
  containerId: string;
  lines: number;
  output: string;
}

export interface CertbotEntry {
  domain: string;
  type: "domain" | "subdomain";
  hasCertificate: boolean;
  status: "missing" | "valid" | "expiring" | "expired" | "unknown";
  expiresAt: string | null;
  issuer: string | null;
  path: string | null;
}

export interface CertbotData {
  mode: "real";
  available: boolean;
  reason?: string;
  emailConfigured: boolean;
  email: string;
  rootPath: string;
  entries: CertbotEntry[];
}

export interface CertbotEmailConfig {
  email: string;
  emailConfigured: boolean;
  source: "client" | "env" | "none";
}

export interface CertbotActionResult {
  ok: boolean;
  mode: "real";
  domain: string;
  action: "issue" | "renew" | "delete";
  output: string;
}

export interface NotificationConfig {
  enabled: boolean;
  provider: "resend" | "mw";
  hasApiKey: boolean;
  credentialId: number | null;
  fromAddress: string;
  toAddress: string;
  updatedAt: string | null;
}

export type PushEventType = "health_check" | "deploy_blocked" | "deploy_unhealthy" | "rollback_failed" | "rollback_recovered" | "system_update_failed" | "certificate_expiring" | "certificate_renewal_failed" | "backup_failed" | "hostinger_traffic_quota";
export interface PushConfig {
  identityError?: string | null;
  supported: boolean;
  enabled: boolean;
  subject: string;
  events: Record<PushEventType, boolean>;
  vapidPublicKey: string;
}
export interface PushStatus {
  enabled: boolean;
  identityError: string | null;
  pending: number;
  retrying: number;
  leased: number;
  accepted24h: number;
  permanentFailures24h: number;
  oldestPendingAgeSeconds: number | null;
  lastWorkerPollAt: string | null;
  lastSuccessfulAcceptanceAt: string | null;
  queueWarning: string | null;
}
export interface PushBrowser {
  id: number;
  label: string;
  createdAt: string;
  updatedAt: string;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
}
export interface PushTestResult {
  ok: boolean;
  results: { id: number; label: string; ok: boolean; expired?: boolean; error?: string }[];
}

export interface NginxApplyResult {
  ok: boolean;
  mode: "real";
  targetPath: string;
  backupPath: string | null;
  restored: boolean;
  output: string;
}


export interface SelfUpdateStatus {
  id: string;
  status: "running" | "success" | "failed" | "rolled-back";
  output: string;
  startedAt?: string;
  phase?: "preparing" | "backup" | "switching" | "verifying" | "rollback";
  target?: string;
}

export interface SetupStatus {
  initialized: boolean;
}

export interface SetupLoginResult {
  token: string;
  kind: "bootstrap" | "recovery";
  expiresIn: number;
}

export interface AppUpdateCheck {
  ok: boolean;
  error: string | null;
  /** The branch this server updates from. */
  branch: string;
  current: CommitInfo | null;
  /** Newer commits on that branch: what Update would install. */
  available: CommitInfo[];
  /** Commits on main not promoted to stable yet (CI still running or failed). */
  pending: CommitInfo[];
  commitUrl: string | null;
  checkedAt: string;
  mode: "release" | "branch";
  releases: StackportRelease[];
  /** Older available releases the server may go back to. */
  downgrades: StackportRelease[];
  installedRelease: StackportRelease | null;
  releaseUrl: string | null;
}

/** The last completed update check, served from the server's memory. */
export interface AppUpdateSummary {
  checkedAt: string;
  mode: "release" | "branch";
  installed: string | null;
  /** The installed release has been withdrawn: move off it. */
  installedWithdrawn: boolean;
  latest: { tag: string | null; label: string; publishedAt: string | null } | null;
  downgrades: number;
}

export interface StackportRelease {
  tag: string;
  sha: string;
  publishedAt: string;
  withdrawn: boolean;
}

export interface SystemUpdateConfig {
  credentialId: number | null;
}


export interface GlobalRealtimeEvent {
  id: string;
  type: "nginx:flow" | "system:update" | "docker:flow";
  status: "started" | "running" | "success" | "failed";
  title: string;
  message: string;
  projectId?: number;
  projectName?: string;
  /** SSL-issue flow only — disambiguates "this project's this domain" when a
   *  project has several domains issuing SSL concurrently. */
  domainId?: number;
  updateMode?: "full" | "frontend";
  output?: string;
  stream?: "stdout" | "stderr" | "status";
  step?: string;
  done?: boolean;
  createdAt: string;
}

export type NginxDocumentKind = "generated" | "general" | "project" | "failed";

export interface NginxDocument {
  kind: NginxDocumentKind;
  path: string;
  editable: boolean;
  content: string;
  updatedAt: string | null;
  sizeBytes: number | null;
}

export interface NotificationLogEntry {
  id: number;
  channel: "email" | "web_push";
  eventType: string;
  recipient: string;
  subject: string;
  result: "ok" | "error";
  errorMessage: string | null;
  projectName: string | null;
  sentAt: string;
}

export interface NginxDomainStat {
  host: string;
  requests: number;
  errors: number;
  bytes: number;
  avgRtMs: number | null;
  p50ResponseMs: number | null;
  p95ResponseMs: number | null;
  uniqueIps: number;
  botRequests: number;
  statusCodes: Record<string, number>;
  methodCounts: Record<string, number>;
  topPaths: Array<{ path: string; count: number }>;
  timeSeries: NginxTimePoint[];
}

/** `errors` counts every 4xx/5xx response; `serverErrors` is the 5xx share of it. */
export interface NginxTimePoint {
  ts: string;
  count: number;
  errors: number;
  serverErrors: number;
}

/** What a traffic response actually covers (see the server's readNginxLog). */
export interface LogCoverage {
  oldestAt: string | null;
  /** The read hit the line or byte cap, so older traffic in the period is missing. */
  capped: boolean;
  clearedAt: string | null;
}

export interface NginxMetrics {
  latestAt?: string | null;
  available: boolean;
  error?: string;
  logPath?: string;
  period?: string;
  serverIps?: string[];
  coverage?: LogCoverage;
  totalRequests?: number;
  errorRate?: number;
  statusCodes?: Record<string, number>;
  topPaths?: Array<{ path: string; count: number }>;
  timeSeries?: NginxTimePoint[];
  granularity?: "hour" | "day";
  domains?: NginxDomainStat[];
  bytesTotal?: number;
  uniqueIps?: number;
  botRequests?: number;
  methodCounts?: Record<string, number>;
  p50ResponseMs?: number | null;
  p95ResponseMs?: number | null;
  hasExtendedFormat?: boolean;
}

export interface NginxLogEntry {
  time: string;
  ip: string;
  method: string;
  path: string;
  status: number;
  bytes: number;
  ua: string | null;
  host: string | null;
  requestTimeMs: number | null;
}

export interface NginxLogEntriesResult {
  available: boolean;
  error?: string;
  logPath?: string;
  period?: string;
  serverIps?: string[];
  coverage?: LogCoverage;
  hasExtendedFormat?: boolean;
  entries: NginxLogEntry[];
  truncated: boolean;
}

export interface HardwareSample {
  cpuPercent: number;
  memPercent: number;
  memUsedMb: number;
  memTotalMb: number;
  load1: number;
  /** Host network throughput (bytes/s); null without the host /sys mount. */
  netRxBps: number | null;
  netTxBps: number | null;
  /** Docker's filesystem; null without the Docker data root mount. */
  diskUsedPct: number | null;
  sampledAt: string;
}

export interface HardwareHistoryPoint {
  ts: string;
  cpuAvg: number;
  cpuMax: number;
  memAvg: number;
  memMax: number;
  load1: number;
  netRxBps: number | null;
  netTxBps: number | null;
  diskUsedPct: number | null;
}

export interface HardwareData {
  cpuCount: number;
  hostname: string;
  uptimeS: number;
  /** Docker's filesystem now; null when it can't be read. */
  disk: { freeBytes: number; totalBytes: number; path: string | null } | null;
  latest: HardwareSample | null;
  history: HardwareHistoryPoint[];
}

export interface ProjectMemoryDenominators {
  memHostPercent: number | null;
  memConfiguredLimitMb: number | null;
  memConfiguredUsedMb: number | null;
  memLimitScope: "all" | "some" | "none" | null;
}

export interface ProjectResourceSample extends ProjectMemoryDenominators {
  cpuPercent: number;
  memUsedMb: number;
  memLimitMb: number;
  memPercent: number;
  netRxMb: number | null;
  netTxMb: number | null;
  sampledAt: string;
}

export interface ProjectResourceHistoryPoint {
  ts: string;
  cpuAvg: number;
  cpuMax: number;
  memAvg: number;
  memMax: number;
  memUsedMb: number;
  memUsedMaxMb: number;
  netRxMb: number | null;
  netTxMb: number | null;
}

export interface ProjectFolderSizeSample {
  sizeBytes: number;
  sampledAt: string;
}

export interface ProjectFolderSizeHistoryPoint {
  ts: string;
  sizeBytes: number;
}

/** Mirrors src/application/realtime.ts's ProjectResourceSampleEvent — pushed live
 *  on the `project:${id}` room the instant the sampler writes a new sample. */
export interface ProjectResourceSampleEvent {
  projectId: number;
  sample: ProjectResourceSample;
}

export interface ProjectResourceData {
  latest: ProjectResourceSample | null;
  history: ProjectResourceHistoryPoint[];
  diskSize: {
    latest: ProjectFolderSizeSample | null;
    history: ProjectFolderSizeHistoryPoint[];
  };
}

export interface ProjectResourceSummaryItem extends ProjectMemoryDenominators {
  projectId: number;
  name: string;
  cpuPercent: number | null;
  memUsedMb: number | null;
  memPercent: number | null;
  netRxMb: number | null;
  netTxMb: number | null;
  diskSizeMb: number | null;
  sampledAt: string | null;
}

export interface ProjectResourceSummary {
  projects: ProjectResourceSummaryItem[];
}

export type ResourceMetric = "cpu" | "mem" | "net" | "disk";

export interface ProjectResourceTimeseriesSeries {
  projectId: number;
  name: string;
  values: (number | null)[];
}

export interface ProjectResourcesTimeseries {
  buckets: string[];
  granularity: "5m" | "day";
  series: ProjectResourceTimeseriesSeries[];
}

/** Settings > API, MCP and live status (GET and PUT /status-stream). */
export interface StatusStreamInfo {
  enabled: boolean;
  path: string;
  /** A name for this Stackport an adapter can use in its topics. */
  instance: string;
  /** What the server enforces. */
  limits: { maxConnections: number; maxConnectionsPerToken: number; maxFailuresPerAddress: number; lockoutMinutes: number; revalidateSeconds: number; heartbeatSeconds: number };
  /** Live status tokens that are still valid. */
  tokens: number;
  connections: { tokenName: string; address: string; since: string; group: string | null }[];
}

/** An API token for the MCP endpoint. The token value itself is only returned once, on creation. */
export interface ApiToken {
  id: number;
  name: string;
  prefix: string;
  scopes: string[];
  /** A write token acts only on projects in this group; null means every project. */
  projectGroup: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

/** GET /oauth/requests/:id: what an MCP client is asking to connect with (server: modules/identity/routes/oauth.ts). */
export interface OAuthRequestInfo {
  clientName: string;
  redirectHost: string;
  redirectUri: string;
  /** True when the client runs on this machine; false when the approval is sent to a web address. */
  local: boolean;
  expiresAt: string;
  groups: string[];
}

/** An MCP client the admin approved through OAuth and that can still renew its access. */
export interface OAuthConnection {
  id: number;
  clientName: string;
  scopes: string[];
  projectGroup: string | null;
  connectedAt: string;
  expiresAt: string;
}

/** GET /projects/:id/deploy-preview and /rollback-preview (server: modules/deployments/preview.ts). */
export interface PreviewCommit {
  sha: string;
  message: string;
  author: string | null;
  date: string | null;
}

export interface PreviewRevision {
  sha: string | null;
  branch: string | null;
  composeFileName: string | null;
}

export interface DiffLine {
  type: "context" | "add" | "remove";
  text: string;
}

export interface DiffHunk {
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export interface RevisionPreview {
  from: PreviewRevision | null;
  to: PreviewRevision;
  commits: {
    status: "ahead" | "behind" | "diverged" | "identical";
    added: PreviewCommit[];
    addedTotal: number;
    removed: PreviewCommit[];
    removedTotal: number;
  } | null;
  commitsNote: string | null;
  compose: {
    fromFile: string | null;
    toFile: string | null;
    basis: "source" | "effective";
    diff: { identical: boolean; tooLarge: boolean; hunks: DiffHunk[] };
  } | null;
  composeNote: string | null;
  /** Rollback previews only: the revision the rollback will restore. */
  targetId?: number;
}

/** GET /projects/:id/compose-policy (server: modules/deployments/compose/policy.ts). */
export interface PolicyViolation {
  service: string;
  key: string;
  problem: string;
  fix: string;
}

export interface ComposePolicyResult {
  /** Null when there is no checkout or no Compose file selected yet. */
  composeFile: string | null;
  /** Problems in the file as written; every project is checked for these. */
  violations: PolicyViolation[];
  /** What Compose will actually run. `checked` is false when the file could not be resolved. */
  resolved: { checked: boolean; reason?: string; previewUnavailable?: boolean; violations: PolicyViolation[] };
  /** Whether a deploy rejects the resolved problems or only warns about them. */
  enforced: boolean;
}

export interface ComposeRepairPreview {
  fileName: string;
  repository: string | null;
  branch: string | null;
  head: string | null;
  changes: { service: string; containerPorts: number[] }[];
  patch: string | null;
  note?: string;
  validation: { ok: boolean; issues: string[] } | null;
  confirmationId: string | null;
  publishUnavailable: string | null;
}

export interface NetworkGroupHostname { service: string; hostname: string }

export interface NetworkGroupView {
  group: string | null;
  services: string[];
  availableServices: string[];
  hostnames: NetworkGroupHostname[];
  peers: { projectId: number; name: string; services: string[]; hostnames: NetworkGroupHostname[] }[];
  /** Set by a save: false when Docker could not be updated now (it is applied on the next deploy). */
  applied?: boolean;
  warning?: string;
}

/** Settings > Paired servers (GET /peers). Keys and pairing codes are never listed. */
export type PeerGrant = "projects:read" | "projects:write" | "projects:env" | "projects:secrets" | "projects:shell" | "projects:destroy" | "projects:transfer" | "host:read";
export type PeerState = "online" | "offline" | "revoked" | "identity-mismatch" | "version-mismatch" | "unknown";
export interface PeerTarget {
  id: number; instanceId: string; name: string; endpoint: string; certFingerprint: string | null; grants: PeerGrant[]; protocol: number; createdAt: string; lastSeenAt: string | null;
  status: { state: PeerState; message?: string; checkedAt?: string };
  /** What the peer last reported (null until it has, or when it was granted neither read grant). Kept in memory; `summaryAt` says how old it is. */
  summary: StatusSummary | null;
  summaryAt: string | null;
}
export interface PeerController { id: number; instanceId: string; name: string; grants: PeerGrant[]; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }
export interface PeersOverview {
  self: { id: string; name: string };
  selfSignedFingerprint: string | null;
  grantsAvailable: PeerGrant[];
  grantImplications: Record<PeerGrant, PeerGrant[]>;
  controlling: PeerTarget[];
  controlledBy: PeerController[];
}
/** Moving a project between instances: this instance is the controller, and each side is this instance or a paired peer. */
export type MoveEndpoint = { kind: "local" } | { kind: "peer"; peerId: number };
export type MoveRunState = "preparing" | "transferring" | "importing" | "certificate-review" | "starting" | "awaiting-confirmation" | "committing" | "done" | "aborting" | "aborted" | "failed" | "interrupted" | "needs-attention";
export interface MoveStep { name: string; status: "running" | "ok" | "failed"; detail: string; at: string }
export interface MoveRun {
  id: string;
  source: MoveEndpoint;
  target: MoveEndpoint;
  projectName: string;
  state: MoveRunState;
  steps: MoveStep[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
  /** What the target last said about its copy, and the source about its move (null when it cannot be reached or the move has ended). */
  transfer: { state: string; projectId: number | null; receivedBytes: number; digest: string | null; warnings: string[]; notCarried: string[]; hostnames: string[] } | null;
  sourceMove: { state: string; sentBytes: number; digest: string | null } | null;
}
/** How the target instance reaches GitHub for a moved project: its own token, its own GitHub App, or nothing (a public repository). */
export type MoveAuth = { mode: "token"; credentialId: number } | { mode: "app"; installationId?: number; repositoryId?: number } | { mode: "none" };
export interface MoveGithubAuth { credentials: { id: number; alias: string; isDefault: boolean }[]; app: { installationId: number; repositoryId: number; fullName: string }[] }
export interface MoveDomains { bases: { name: string; isDefault: boolean }[]; used: string[] }
export interface PairingCodeResult { code: string; expiresAt: string; grants: PeerGrant[] }

/** A peer's projects, as the peer itself reports them (GET /peers/targets/:id/projects ...). `stale` means the peer could not be reached and this is its last answer. */
export interface PeerRead<T> { data: T; stale: boolean; fetchedAt: string }
export type RemoteProjectState = "ready" | "starting" | "problem" | "down" | "not-deployed" | "paused";
export interface RemoteProject {
  id: number;
  name: string;
  group?: string | null;
  classification?: ProjectClassification | null;
  sourceType: "github" | "upload";
  githubRepo: string | null;
  branch: string | null;
  paused: boolean;
  favorite: boolean;
  status: { state: RemoteProjectState; reason?: string | null; containers: { running: number; total: number }; health: "ok" | "failing" | "unknown" | "none"; lastCheckedAt: string | null; traffic: { windowS: number; requests: number; serverErrors: number; errorRatePct: number | null; p95Ms: number | null } | null } | null;
  domains: { id: number; domain: string }[];
  lastCommit: { sha: string; message: string | null; author: string | null; at: string | null } | null;
  createdAt: string;
  updatedAt: string;
}
export interface RemoteProjectDetail extends RemoteProject {
  composeFile: string | null;
  availableComposeFiles: string[];
  deployTrigger: string;
  healthCheck: { endpoint: string | null; intervalS: number; graceS: number };
  hardenedDefaults: boolean;
  composePolicyEnforced: boolean;
  volumesManaged: boolean;
  ingressIsolated: boolean;
  networkGroup: string | null;
}
export interface RemoteDeploy { id: string; kind: string; commitSha: string | null; commitMessage: string | null; commitAuthor: string | null; branch: string | null; triggeredBy: string; status: string; createdAt: string; completedAt: string | null; hasLog: boolean }

/** The live status model (host, projects, actions, alerts), as a peer reports it to a controller with the matching grants. */
export interface PeerHostStatus { cpuPercent: number; memPercent: number; memUsedMb: number; memTotalMb: number; load1: number; diskUsedPct: number | null; netRxBps: number | null; netTxBps: number | null; sampledAt: string }
export interface PeerAction { id: string; kind: string; projectId: number | null; projectName: string | null; startedAt: string; phase: string | null; percent: number | null; etaSeconds: number | null }
export interface PeerAlert { id: string; severity: "warning" | "critical"; code: string; scope: "host" | "project"; projectId: number | null; subject: string; message: string; since: string }
export interface PeerStatusReport {
  host: PeerHostStatus | null;
  projects: { id: number; name: string; state: RemoteProjectState; /** Absent from a server before 1.15. */ reason?: string | null; containers: { running: number; total: number } }[];
  actions: PeerAction[];
  alerts: PeerAlert[];
  ageSeconds: number | null;
}
export type LocalStatusProject = PeerStatusReport["projects"][number] & {
  group: string | null;
  classification?: ProjectClassification | null;
  health: "ok" | "failing" | "unknown" | "none";
  lastCheckedAt: string | null;
  traffic: { windowS: number; requests: number; serverErrors: number; errorRatePct: number | null; p95Ms: number | null } | null;
};
export interface LocalStatusReport extends Omit<PeerStatusReport, "projects"> {
  projects: LocalStatusProject[];
  stale: boolean;
  observedAt: number;
  telemetry?: Record<string, { lastSuccessAt: string | null; lastAttemptAt: string | null; error: string | null }>;
}
export interface StatusSummary {
  host: PeerHostStatus | null;
  projects: { total: number; ready: number; starting?: number; problem: number; down: number; notDeployed: number; paused: number };
  runningActions: number;
  alerts: { total: number; critical: number };
}

// ── full backup and restore ────────────────────────────────────────────────
export interface FullBackupView { id: string; state: "running" | "done" | "failed"; steps: { at: string; text: string }[]; file: string | null; size: number | null; error: string | null; warning?: string | null; createdAt: string }

export type ScheduledBackupScope = "configuration" | "full";
export interface BackupSchedule {
  scope: ScheduledBackupScope;
  enabled: boolean;
  timeUtc: string;
  weekday: number | null;
  keepCount: number;
  windowMinutes: number | null;
  nextRun: number | null;
}
export interface BackupDestination { region: string; bucket: string; prefix: string; credentialId: number; enabled: boolean }
export interface BackupScheduleSettings {
  schedules: BackupSchedule[];
  passphraseConfigured: boolean;
  b2: (BackupDestination & { revision: string }) | null;
}
export interface BackupScheduleUpdate {
  configuration?: Pick<BackupSchedule, "enabled" | "timeUtc" | "keepCount" | "weekday">;
  full?: NonNullable<BackupScheduleUpdate["configuration"]> & { windowMinutes: number };
  passphrase?: string;
  b2?: BackupDestination | null;
}
export interface ScheduledBackupRun {
  id: string; scope: ScheduledBackupScope; scheduledFor: number | null; createdAt: number;
  finishedAt: number | null; archiveState: "queued" | "running" | "done" | "failed" | "missed" | "canceled";
  archiveError: string | null; archiveWarning: string | null; size: number | null; sha256: string | null; localAvailable: boolean;
  uploadState: "disabled" | "pending" | "uploading" | "retrying" | "done" | "failed";
  uploadError: string | null; uploadAttempts: number; uploadRetryAt: number | null;
  uploadedAt: number | null; bucket: string | null; objectKey: string | null;
}
export type ProjectBackupCopyMode = "snapshot" | "dump" | "live" | "verified" | "stop";
export interface ProjectBackupSettings { copyMode: ProjectBackupCopyMode; dumpService: string | null; dumpCommand: string | null }
export interface ProjectBackupSettingsView extends ProjectBackupSettings { projectId: number; projectName: string }
export interface ProjectBackupScheduleInput { enabled: boolean; timeUtc: string; weekday: number | null; keepCount: number }
export interface ProjectBackupSchedule extends ProjectBackupScheduleInput { projectId: number; projectName: string; nextRun: number | null }
export interface ProjectBackupRun {
  id: string; projectId: number; projectName: string; scheduledFor: number | null; createdAt: number; finishedAt: number | null;
  archiveState: ScheduledBackupRun["archiveState"]; archiveError: string | null; size: number | null; localAvailable: boolean;
  uploadState: ScheduledBackupRun["uploadState"]; uploadError: string | null; uploadRetryAt: number | null; uploadedAt: number | null;
  bucket: string | null; objectKey: string | null;
  restoreState: "running" | "done" | "failed" | null; restoreError: string | null; restoredProjectId: number | null; restoredName: string | null;
}
export interface ProjectBackupStatus { schedules: ProjectBackupSchedule[]; runs: ProjectBackupRun[] }
export interface ScheduledBackupStatus {
  settings: BackupScheduleSettings;
  runs: ScheduledBackupRun[];
  latest: { scope: ScheduledBackupScope; localAt: number | null; uploadedAt: number | null }[];
  recoveringProjects: boolean;
}
export interface RestorePreview {
  previewId: string;
  configurationOnly: boolean;
  source: { instance: { id: string; name: string }; createdAt: string; stackportVersion: string };
  projects: { id: number; name: string; size: number; wasRunning: boolean; hostnames: string[] }[];
  instanceSize: number;
  findings: { level: "error" | "warn"; message: string }[];
  current: { exists: boolean; instanceId: string | null; instanceName: string | null; projects: number; name: string | null };
  notCarried: string[];
  confirmName: string;
}
export interface RemoteBackupObject { key: string; size: number; modifiedAt: string | null }
export interface LocalBackupSource { id: string; kind: "manual" | "scheduled"; scope: ScheduledBackupScope; size: number | null; createdAt: number }
export interface RestoreProjectOutcome { id: number; name: string; state: "waiting" | "importing" | "starting" | "done" | "failed"; message: string | null }
export interface RestoreStatus {
  plan: { mode: "recover" | "clone"; startedAt: string; configurationOnly?: boolean; source: { id: string; name: string }; projects: { id: number; projectName: string }[] } | null;
  host: { state: "none" | "running" | "done" | "failed"; output: string };
  finish: { running: boolean; finished: boolean; mode: "recover" | "clone"; outcomes: RestoreProjectOutcome[] } | null;
  preview: boolean;
}

/** Server > Network: containers, their addresses, and the ways in from outside. */
export interface PublishedPort { hostIp: string; hostPort: number; containerPort: number; protocol: string; public: boolean }

export interface TopologyContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  health: string | null;
  role: "nginx" | "tcp-proxy" | "stackport" | "project" | "other";
  projectId: number | null;
  group: string;
  service: string | null;
  networks: { name: string; ip: string | null; aliases: string[] }[];
  exposedPorts: string[];
  published: PublishedPort[];
  hostNetwork: boolean;
}

export interface TopologyRoute {
  id: string;
  hostname: string;
  projectId: number | null;
  group: string;
  service: string;
  containerPort: number | null;
  useSsl: boolean;
  certificate: { status: "valid" | "expiring" | "expired" | "missing" | "unknown"; expiresAt: string | null } | null;
  addresses: string[];
  containerId: string | null;
}

export interface TopologyForward {
  id: number;
  publicPort: number;
  projectId: number;
  group: string;
  service: string;
  containerPort: number;
  proxyProtocol: ProxyProtocol;
  lastError: string | null;
  listening: boolean;
  proxyContainerId: string | null;
  containerId: string | null;
}

export interface TopologyWarning {
  id: string;
  severity: "info" | "warning" | "error";
  target: { type: "route" | "forward" | "container"; id: string };
  message: string;
}

export interface Topology {
  generatedAt: string;
  networks: DockerNetworkInfo[];
  containers: TopologyContainer[];
  routes: TopologyRoute[];
  forwards: TopologyForward[];
  warnings: TopologyWarning[];
}
