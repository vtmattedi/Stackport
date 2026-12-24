import type { DnsApproval, DnsChange, DnsPreview, DnsRecord, DnsZone, DomainSearchResult, HostingerConfiguration, HostingerSettings, HostingerVps, VerificationResult } from "./domainManagement";
import type {
  AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON,
} from "@simplewebauthn/browser";
import type {
  PasskeySettings,
  CreateInstanceInput,
  ProjectClassification,
  ProjectView,
  UpdateInstanceInput,
  ActivityKind,
  ActivityPage,
  AuditLogQuery,
  RevisionPreview,
  ComposePolicyResult,
  ComposeRepairPreview,
  AuditLogResult,
  Instance,
  OrganizationBatchInput,
  OrganizationBatchResult,
  DeployTrigger,
  DeployTriggerResult,
  ProjectWebhookInfo,
  ProjectDomain,
  TcpExposure,
  ProxyProtocol,
  CertificateConsumer,
  ProjectCertificate,
  ComposeEnvFileRef,
  ComposeIngressTarget,
  ActionStartResponse,
  ProjectActionsSnapshot,
  SystemActionsSnapshot,
  ProjectRepoFolderScanResult,
  ProjectEnvFile,
  Credential,
  VaultCredential,
  SystemData,
  ComposeActionResult,
  DockerContainerLogsResult,
  ResourceMetric,
  ProjectResourcesTimeseries,
  SetupStatus,
  SetupLoginResult,
  CertbotEmailConfig,
  NginxDocument,
  NginxDocumentKind,
  SelfUpdateStatus,
  AppUpdateCheck,
  AppUpdateSummary,
  SystemUpdateConfig,
  DockerStorageThresholds,
  HardeningDefaults,
  ProjectEnforcement,
  NetworkHeadroom,
  NetworkOverview,
  NetworkRemoval,
  PowerPreflight,
  PowerState,
  IngressHealth,
  IngressIsolationResult,
  GithubSettings,
  GithubInstallation,
  GithubManifestStart,
  GithubDelivery,
  GithubRepositoryInspection,
  StatusStreamInfo,
  GithubScanEntry,
  GithubImportOutcome,
  ManagedDomain,
  McpToolInfo,
  HostnameOverview,
  NetworkGroupView,
  AppVersionInfo,
  NotificationConfig,
  NotificationLogEntry,
  PushConfig,
  PushStatus,
  PushBrowser,
  PushTestResult,
  GitHubPollerConfig,
  ProjectBranchesResult,
  ComposeFileContent,
  ProjectDeploy,
  ProjectDeploymentRevision,
  MetricsData,
  NginxMetrics,
  NginxLogEntriesResult,
  HardwareData,
  ProjectResourceData,
  ProjectResourceSummary,
  ApiToken,
  OAuthRequestInfo,
  OAuthConnection,
  ActionSummary,
  ComposeVariableStatus,
  PeersOverview,
  PeerTarget,
  MoveAuth,
  FullBackupView,
  BackupScheduleSettings,
  BackupDestination,
  BackupScheduleUpdate,
  ScheduledBackupScope,
  ScheduledBackupRun,
  ScheduledBackupStatus,
  ProjectBackupSettings,
  ProjectBackupSettingsView,
  ProjectBackupSchedule,
  ProjectBackupScheduleInput,
  ProjectBackupRun,
  ProjectBackupStatus,
  RestorePreview,
  RestoreStatus,
  LocalBackupSource,
  RemoteBackupObject,
  MoveDomains,
  MoveGithubAuth,
  MoveEndpoint,
  MoveRun,
  PairingCodeResult,
  PeerRead,
  PeerStatusReport,
  StatusSummary,
  LocalStatusReport,
  RemoteProject,
  RemoteProjectDetail,
  RemoteDeploy,
} from "./types";

// The session itself is an httpOnly cookie the browser holds and scripts cannot read
// (S6). This flag only remembers that we signed in, so the app knows whether to show
// the login page; the server decides whether the session is still valid.
const SIGNED_IN_KEY = "stackport_signed_in";

// Earlier versions kept the session token itself here, readable by any script on the
// page and valid for days. Drop a leftover one.
try { localStorage.removeItem("stackport_token"); } catch { /* storage unavailable */ }

export function markSignedIn(): void {
  try { localStorage.setItem(SIGNED_IN_KEY, "1"); } catch { /* storage unavailable */ }
}

export function markSignedOut(): void {
  try { localStorage.removeItem(SIGNED_IN_KEY); } catch { /* storage unavailable */ }
}

/** Sends the browser to the sign-in page, remembering the page it was on so Login can return there (the OAuth consent page needs this). */
export function redirectToLogin(): void {
  const { pathname, search } = window.location;
  window.location.href = pathname === "/" ? "/" : `/?next=${encodeURIComponent(pathname + search)}`;
}

export function isAuthenticated(): boolean {
  try { return localStorage.getItem(SIGNED_IN_KEY) === "1"; } catch { return false; }
}

/** Sent on every API call: the server requires it, with the cookie, on requests that
 *  change state. A page on another site cannot add it without a CORS preflight. */
export function sessionHeaders(): Record<string, string> {
  return { "X-Requested-With": "stackport" };
}

// Deliberately separate from the main token above — a setup-flow session
// (bootstrap or admin-recovery) is a different, short-lived, single-purpose
// credential (see routes/setup.ts) and must never be mistaken for a normal
// logged-in session by isAuthenticated()'s callers. sessionStorage (not
// localStorage) since it's meant to be gone once the tab/setup flow ends.
const SETUP_TOKEN_KEY = "stackport_setup_token";

export function getSetupToken(): string | null {
  return sessionStorage.getItem(SETUP_TOKEN_KEY);
}

export function setSetupToken(token: string): void {
  sessionStorage.setItem(SETUP_TOKEN_KEY, token);
}

export function clearSetupToken(): void {
  sessionStorage.removeItem(SETUP_TOKEN_KEY);
}

/** Names one user action, so a repeat of the same request (a retry after a lost answer) cannot act twice on the peer. crypto.randomUUID needs a secure context, which a raw-IP install is not. */
export function newOperationId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `op-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** The peer's or server's own code for the refusal (`operation-in-progress`, `forbidden`, ...), when it gave one. */
    public readonly code?: string
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  opts: { skipAuthRedirect?: boolean } = {}
): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...sessionHeaders(),
      ...(init.headers ?? {}),
    },
  });

  // On 401 for protected calls, clear token and redirect to login.
  // Skip this for the login endpoint itself — a 401 there means wrong credentials,
  // not an expired session, so we want to show the error in-page.
  if (res.status === 401 && !opts.skipAuthRedirect) {
    markSignedOut();
    redirectToLogin();
    throw new ApiError(401, "Unauthorized");
  }

  if (res.headers.get("X-Auth-Revoked") === "1") {
    markSignedOut();
    redirectToLogin();
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => ({ error: "Request failed" }))) as {
      error?: string;
      code?: string;
    };
    throw new ApiError(res.status, body.error ?? "Request failed", body.code);
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

// Separate from request<T>() above: setup routes use their own short-lived
// setup-token (getSetupToken(), never the main auth token) and a failed call here
// must never trigger request()'s "clear the main token and redirect" 401 handling
// — there's no main session to clear during bootstrap.
async function setupRequest<T>(path: string, init: RequestInit = {}, useToken = true): Promise<T> {
  const token = useToken ? getSetupToken() : null;
  const res = await fetch(`/api/setup${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });

  if (!res.ok) {
    const body = (await res.json().catch(() => ({ error: "Request failed" }))) as { error?: string };
    throw new ApiError(res.status, body.error ?? "Request failed");
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

/**
 * Start (or check on) a long-running action. The server responds 200 when the
 * action was started and 409 when one is already running for that slot — both
 * carry an `ActionStartResponse` body, so neither is treated as an error here.
 */
async function requestActionStart(
  path: string,
  init: RequestInit = { method: "POST" }
): Promise<ActionStartResponse> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...sessionHeaders(),
      ...(init.headers ?? {}),
    },
  });

  if (res.status === 401) {
    markSignedOut();
    redirectToLogin();
    throw new ApiError(401, "Unauthorized");
  }

  if (res.headers.get("X-Auth-Revoked") === "1") {
    markSignedOut();
    redirectToLogin();
  }

  const body = (await res.json().catch(() => null)) as ActionStartResponse | { error?: string } | null;
  if (body && "started" in body) return body as ActionStartResponse;
  throw new ApiError(res.status, body?.error ?? "Request failed");
}

/**
 * Same started/busy contract as `requestActionStart`, but for a multipart body —
 * `Content-Type` is intentionally left unset so the browser fills in the
 * multipart boundary itself (setting it manually here would omit the boundary
 * parameter and break parsing server-side).
 */
async function requestActionStartMultipart(path: string, formData: FormData): Promise<ActionStartResponse> {
  const res = await fetch(`/api${path}`, {
    method: "POST",
    headers: sessionHeaders(),
    body: formData,
  });

  if (res.status === 401) {
    markSignedOut();
    redirectToLogin();
    throw new ApiError(401, "Unauthorized");
  }

  if (res.headers.get("X-Auth-Revoked") === "1") {
    markSignedOut();
    redirectToLogin();
  }

  const body = (await res.json().catch(() => null)) as ActionStartResponse | { error?: string } | null;
  if (body && "started" in body) return body as ActionStartResponse;
  throw new ApiError(res.status, body?.error ?? "Request failed");
}

function buildQuery(params: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if ((typeof value === "string" || typeof value === "number" || typeof value === "boolean") && value !== "") {
      search.set(key, String(value));
    }
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

export const api = {
  getHostinger: () => request<HostingerSettings>("/domain-management/hostinger"),
  saveHostinger: (settings: HostingerConfiguration) =>
    request<HostingerSettings>("/domain-management/hostinger", { method: "PUT", body: JSON.stringify(settings) }),
  listHostingerVps: (credentialId: number) =>
    request<{ servers: HostingerVps[] }>("/domain-management/hostinger/vps", { method: "POST", body: JSON.stringify({ credentialId }) }),
  refreshHostinger: () => request<HostingerSettings>("/domain-management/hostinger/refresh", { method: "POST" }),
  listDnsZones: () => request<{ zones: DnsZone[] }>("/domain-management/zones"),
  setDnsZone: (id: number, enabled: boolean) => request<{ zones: DnsZone[] }>(`/domain-management/zones/${id}`, { method: "PUT", body: JSON.stringify({ enabled }) }),
  verifyHostingerDomain: (id: number) => request<VerificationResult>(`/domain-management/zones/${id}/verify`, { method: "POST" }),
  searchHostingerDomains: (domain: string, tlds: string[]) => request<{ results: DomainSearchResult[] }>("/domain-management/search", { method: "POST", body: JSON.stringify({ domain, tlds }) }),
  listDnsRecords: (id: number) => request<{ records: DnsRecord[] }>(`/domain-management/zones/${id}/records`),
  previewDnsChange: (id: number, change: DnsChange) => request<DnsPreview>(`/domain-management/zones/${id}/records/preview`, { method: "POST", body: JSON.stringify(change) }),
  listDnsApprovals: () => request<{ approvals: DnsApproval[] }>("/domain-management/approvals"),
  confirmDnsChange: (id: number, confirmationId: string) => request<{ outcome: "applied" | "unknown" | "conflict" }>(`/domain-management/zones/${id}/records/confirm`, { method: "POST", body: JSON.stringify({ confirmationId }) }),
  rejectDnsChange: (id: number, confirmationId: string) => request<void>(`/domain-management/zones/${id}/records/reject`, { method: "POST", body: JSON.stringify({ confirmationId }) }),
  login: (username: string, password: string) =>
    request<{ expiresInHours: number; maxHours: number }>(
      "/auth/login",
      { method: "POST", body: JSON.stringify({ username, password }) },
      { skipAuthRedirect: true }
    ),
  passkeyStatus: () => request<{ origin: string | null }>("/auth/passkeys/status", {}, { skipAuthRedirect: true }),
  passkeyLoginOptions: () => request<PublicKeyCredentialRequestOptionsJSON>(
    "/auth/passkeys/login/options", { method: "POST" }, { skipAuthRedirect: true },
  ),
  verifyPasskeyLogin: (challenge: string, response: AuthenticationResponseJSON) => request<{ expiresInHours: number; maxHours: number }>(
    "/auth/passkeys/login/verify", { method: "POST", body: JSON.stringify({ challenge, response }) }, { skipAuthRedirect: true },
  ),
  listPasskeys: () => request<PasskeySettings>("/auth/passkeys"),
  passkeyRegistrationOptions: (name: string, currentPassword: string) => request<PublicKeyCredentialCreationOptionsJSON>(
    "/auth/passkeys/register/options", { method: "POST", body: JSON.stringify({ name, currentPassword }) },
  ),
  verifyPasskeyRegistration: (challenge: string, response: RegistrationResponseJSON) => request<void>(
    "/auth/passkeys/register/verify", { method: "POST", body: JSON.stringify({ challenge, response }) },
  ),
  renamePasskey: (id: number, name: string, currentPassword: string) => request<void>(
    `/auth/passkeys/${id}`, { method: "PATCH", body: JSON.stringify({ name, currentPassword }) },
  ),
  revokePasskey: (id: number, currentPassword: string) => request<void>(
    `/auth/passkeys/${id}`, { method: "DELETE", body: JSON.stringify({ currentPassword }) },
  ),
  logout: () => request<void>("/auth/logout", { method: "POST" }),

  // Setup — bootstrap (first install) and admin-recovery share this flow. See
  // routes/setup.ts.
  getSetupStatus: () => setupRequest<SetupStatus>("/status", {}, false),
  setupLogin: (username: string, password: string) =>
    setupRequest<SetupLoginResult>("/login", { method: "POST", body: JSON.stringify({ username, password }) }, false),
  setupCreateAdmin: (username: string, password: string) =>
    setupRequest<{ ok: boolean }>("/admin", { method: "POST", body: JSON.stringify({ username, password }) }),
  setupRecovery: (username: string, password: string) =>
    setupRequest<{ ok: boolean }>("/recovery", { method: "POST", body: JSON.stringify({ username, password }) }),

  getLogs: (query: AuditLogQuery = {}) =>
    request<AuditLogResult>(`/logs${buildQuery(query)}`),
  getActivity: (query: { kind?: ActivityKind; q?: string; before?: string; limit?: number; reads?: boolean } = {}) =>
    request<ActivityPage>(`/logs/activity${buildQuery({ kind: query.kind ?? "", q: query.q ?? "", before: query.before ?? "", limit: query.limit ?? "", reads: query.reads ? "true" : "" })}`),

  // Projects
  listProjects: () => request<ProjectView[]>("/projects"),
  scanProjectRepoFolders: () => request<ProjectRepoFolderScanResult>("/instances/repo-folder-scan"),
  cleanupOrphanFolder: (path: string) => request<{ ok: boolean; log: string }>("/instances/repo-folder-scan/cleanup", { method: "POST", body: JSON.stringify({ path }), headers: { "Content-Type": "application/json" } }),
  /** `projectId` here is the instance whose checkout folder is renamed. */
  renameRepoFolder: (projectId: number, folder: string) =>
    request<{ ok: boolean; message: string }>("/instances/repo-folder-scan/rename", { method: "POST", body: JSON.stringify({ projectId, folder }), headers: { "Content-Type": "application/json" } }),
  /** A project with all its instances. */
  getProject: (projectId: number) => request<ProjectView>(`/projects/${projectId}`),
  /** One instance with its project's context and its domains. */
  getInstance: (instanceId: number) => request<Instance>(`/instances/${instanceId}`),
  updateOrganizationBatch: (input: OrganizationBatchInput) => request<OrganizationBatchResult>("/projects/organization/batch", { method: "POST", body: JSON.stringify(input) }),
  /** `githubApp` creates the project from a repository the GitHub App can use, bound by id, with no token. Creates the project and its primary instance. */
  createProject: (data: Partial<Pick<Instance, "groupName" | "classification" | "internalPort" | "healthCheckEndpoint" | "healthCheckIntervalS" | "githubRepo" | "credentialId" | "githubCredentialId" | "desiredBranch" | "sourceType">> & { name?: string; instanceName?: string; domain?: string; useSsl?: boolean; deferDefaultHostname?: boolean; githubApp?: { installationId: number; repositoryId: number } }) =>
    request<ProjectView>("/projects", { method: "POST", body: JSON.stringify(data) }),
  finishProjectImport: (instanceId: number) => request<{ ok: true }>(`/instances/${instanceId}/import/finish`, { method: "POST" }),
  /** Project-level settings only: name, group, purpose and tags, repository and credentials, security policy. */
  updateProject: (projectId: number, data: Partial<{ name: string; groupName: string | null; classification: ProjectClassification | null; githubRepo: string | null; credentialId: number | null; githubCredentialId: number | null }>) =>
    request<ProjectView>(`/projects/${projectId}`, { method: "PATCH", body: JSON.stringify(data) }),
  /** One instance's own settings: its name, environment, branch, health check and nginx extras. */
  updateInstance: (instanceId: number, data: UpdateInstanceInput) =>
    request<Instance>(`/instances/${instanceId}`, { method: "PATCH", body: JSON.stringify(data) }),
  listInstances: (projectId: number) => request<Instance[]>(`/projects/${projectId}/instances`),
  /** Adds a secondary instance and queues its first deploy. */
  createInstance: (projectId: number, input: CreateInstanceInput) =>
    request<Instance & { firstDeploy: { id: string } | null }>(`/projects/${projectId}/instances`, { method: "POST", body: JSON.stringify(input) }),
  /** Permanently deletes a secondary instance. The primary goes only with its project. */
  deleteInstance: (instanceId: number) => request<void>(`/instances/${instanceId}`, { method: "DELETE" }),
  listProjectDomains: (projectId: number) =>
    request<ProjectDomain[]>(`/instances/${projectId}/domains`),
  getProjectIngressTargets: (projectId: number, composeFile?: string) =>
    request<ComposeIngressTarget[]>(`/instances/${projectId}/ingress-targets${buildQuery({composeFile})}`),
  /** Policy violations in the selected Compose file of the checkout. */
  getProjectComposePolicy: (projectId: number) =>
    request<ComposePolicyResult>(`/instances/${projectId}/compose-policy`),
  previewComposeRepair: (projectId: number) =>
    request<ComposeRepairPreview>(`/instances/${projectId}/compose-repair/preview`, { method: "POST" }),
  publishComposeRepair: (projectId: number, confirmationId: string) =>
    request<{ commitSha: string; commitUrl: string }>(`/instances/${projectId}/compose-repair/publish`, {
      method: "POST", body: JSON.stringify({ confirmationId }),
    }),
  getProjectComposeVariables: (projectId: number) =>
    request<ComposeVariableStatus[]>(`/instances/${projectId}/compose-variables`),
  getProjectComposeEnvFiles: (projectId: number, composeFile?: string) =>
    request<ComposeEnvFileRef[]>(`/instances/${projectId}/compose-env-files${buildQuery({composeFile})}`),
  addProjectDomain: (projectId: number, domain: string, service: string, containerPort: number, allowHttp = false) =>
    request<ProjectDomain & { sslActionId?: string }>(`/instances/${projectId}/domains`, { method: "POST", body: JSON.stringify({ domain, service, containerPort, allowHttp }) }),
  removeProjectDomain: (projectId: number, domainId: number) =>
    request<{ ok: boolean }>(`/instances/${projectId}/domains/${domainId}`, { method: "DELETE" }),
  setProjectDomainSsl: (projectId: number, domainId: number, useSsl: boolean) =>
    request<ProjectDomain>(`/instances/${projectId}/domains/${domainId}`, { method: "PATCH", body: JSON.stringify({ useSsl }) }),
  setProjectDomainRoute: (projectId: number, domainId: number, service: string, containerPort: number) =>
    request<ProjectDomain & { sslActionId?: string }>(`/instances/${projectId}/domains/${domainId}/route`, { method: "PATCH", body: JSON.stringify({ service, containerPort }) }),
  listTcpExposures: (projectId: number) =>
    request<TcpExposure[]>(`/instances/${projectId}/tcp-exposures`),
  addTcpExposure: (projectId: number, publicPort: number, service: string, containerPort: number, proxyProtocol: ProxyProtocol = "off") =>
    request<TcpExposure>(`/instances/${projectId}/tcp-exposures`, { method: "POST", body: JSON.stringify({ publicPort, service, containerPort, proxyProtocol }) }),
  updateTcpExposure: (projectId: number, exposureId: number, service: string, containerPort: number, proxyProtocol: ProxyProtocol) =>
    request<TcpExposure>(`/instances/${projectId}/tcp-exposures/${exposureId}`, { method: "PATCH", body: JSON.stringify({ service, containerPort, proxyProtocol }) }),
  retryTcpExposure: (projectId: number, exposureId: number) =>
    request<{ ok: boolean }>(`/instances/${projectId}/tcp-exposures/${exposureId}/retry`, { method: "POST" }),
  removeTcpExposure: (projectId: number, exposureId: number) =>
    request<{ ok: boolean }>(`/instances/${projectId}/tcp-exposures/${exposureId}`, { method: "DELETE" }),
  listProjectCertificates: (projectId: number) => request<ProjectCertificate[]>(`/instances/${projectId}/certificates`),
  listCertificateSuggestions: (projectId: number) =>
    request<{ hostname: string; consumers: CertificateConsumer[] }[]>(`/instances/${projectId}/certificate-suggestions`),
  dismissCertificateSuggestion: (projectId: number, hostname: string) =>
    request<{ ok: boolean }>(`/instances/${projectId}/certificate-suggestions/${encodeURIComponent(hostname)}`, { method: "DELETE" }),
  addProjectCertificate: (projectId: number, hostname: string, consumers: CertificateConsumer[]) =>
    request<ProjectCertificate>(`/instances/${projectId}/certificates`, { method: "POST", body: JSON.stringify({ hostname, consumers }) }),
  updateProjectCertificate: (projectId: number, id: number, consumers: CertificateConsumer[]) =>
    request<{ ok: boolean }>(`/instances/${projectId}/certificates/${id}`, { method: "PATCH", body: JSON.stringify({ consumers }) }),
  retryProjectCertificate: (projectId: number, id: number) =>
    request<{ ok: boolean }>(`/instances/${projectId}/certificates/${id}/retry`, { method: "POST" }),
  removeProjectCertificate: (projectId: number, id: number) =>
    request<{ ok: boolean }>(`/instances/${projectId}/certificates/${id}`, { method: "DELETE" }),
  /** Permanently deletes the project and every instance it has. */
  deleteProject: (projectId: number) => request<void>(`/projects/${projectId}`, { method: "DELETE" }),
  pauseProject: (id: number) => request<Instance>(`/instances/${id}/pause`, { method: "POST" }),
  resumeProject: (id: number) => request<Instance>(`/instances/${id}/resume`, { method: "POST" }),
  favoriteProject: (projectId: number) => request<ProjectView>(`/projects/${projectId}/favorite`, { method: "POST" }),
  unfavoriteProject: (projectId: number) => request<ProjectView>(`/projects/${projectId}/unfavorite`, { method: "POST" }),
  setDeployTrigger: (id: number, trigger: DeployTrigger) =>
    request<DeployTriggerResult>(`/instances/${id}/deploy-trigger`, { method: "PUT", body: JSON.stringify({ trigger }) }),
  getProjectWebhook: (id: number) => request<ProjectWebhookInfo>(`/instances/${id}/webhook`),
  pingProjectWebhook: (id: number) => request<{ ok: boolean }>(`/instances/${id}/webhook/ping`, { method: "POST" }),
  reinstallProjectWebhook: (id: number) => request<DeployTriggerResult>(`/instances/${id}/webhook/reinstall`, { method: "POST" }),
  checkProject: (id: number) => request<Instance>(`/instances/${id}/check`, { method: "POST" }),
  listProjectEnvFiles: (projectId: number) =>
    request<ProjectEnvFile[]>(`/instances/${projectId}/env-files`),
  createProjectEnvFile: (projectId: number, data: Pick<ProjectEnvFile, "relativePath" | "variables">) =>
    request<ProjectEnvFile>(`/instances/${projectId}/env-files`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateProjectEnvFile: (projectId: number, envId: number, data: Pick<ProjectEnvFile, "relativePath" | "variables">) =>
    request<ProjectEnvFile>(`/instances/${projectId}/env-files/${envId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteProjectEnvFile: (projectId: number, envId: number) =>
    request<void>(`/instances/${projectId}/env-files/${envId}`, { method: "DELETE" }),
  buildProject: (projectId: number) =>
    requestActionStart(`/instances/${projectId}/build`),
  pullProject: (projectId: number, branch?: string | null) =>
    requestActionStart(`/instances/${projectId}/pull`, branch
      ? { method: "POST", body: JSON.stringify({ branch }) }
      : undefined),
  composeProject: (projectId: number) =>
    requestActionStart(`/instances/${projectId}/compose`),
  recreateProject: (projectId: number) =>
    requestActionStart(`/instances/${projectId}/recreate`),
  restartProject: (projectId: number) =>
    requestActionStart(`/instances/${projectId}/restart`),
  forceRebuildProject: (projectId: number) =>
    requestActionStart(`/instances/${projectId}/force-rebuild`),
  redeployProjectContainer: (projectId: number, service: string) =>
    requestActionStart(`/instances/${projectId}/containers/${encodeURIComponent(service)}/redeploy`),
  dropProjectServiceVolumes: (projectId: number, service: string) =>
    requestActionStart(`/instances/${projectId}/containers/${encodeURIComponent(service)}/drop-volumes`),
  deployProject: (projectId: number, branch?: string | null) =>
    requestActionStart(`/instances/${projectId}/deploy`, branch
      ? { method: "POST", body: JSON.stringify({ branch }) }
      : undefined),
  stopProject: (projectId: number) =>
    requestActionStart(`/instances/${projectId}/stop`),
  stopAndPurgeProject: (projectId: number) =>
    requestActionStart(`/instances/${projectId}/stop-purge`),
  setProjectComposeFile: (projectId: number, composeFile: string) =>
    request<Instance>(`/instances/${projectId}/compose-file`, {
      method: "PATCH",
      body: JSON.stringify({ composeFile }),
    }),
  getProjectComposeFileContent: (projectId: number) =>
    request<ComposeFileContent>(`/instances/${projectId}/compose-file/content`),
  /** `deploy: false` only stages and validates the files; nothing is started. */
  uploadProjectCompose: (projectId: number, composeFile: File, supportFiles: { file: File; path: string }[], opts: { deploy?: boolean } = {}) => {
    const formData = new FormData();
    formData.append("composeFile", composeFile);
    for (const { file } of supportFiles) formData.append("files", file);
    formData.append("paths", JSON.stringify(supportFiles.map((f) => f.path)));
    if (opts.deploy === false) formData.append("deploy", "false");
    return requestActionStartMultipart(`/instances/${projectId}/upload`, formData);
  },
  getProjectActions: (projectId: number) =>
    request<ProjectActionsSnapshot>(`/instances/${projectId}/actions`),
  listRunningActions: () => request<ActionSummary[]>("/actions/running"),
  getAction: (id: string, signal?: AbortSignal) => request<ActionSummary>(`/actions/${encodeURIComponent(id)}`, { signal }),
  getActionLog: async (id: string, signal?: AbortSignal): Promise<string> => {
    const res = await fetch(`/api/actions/${encodeURIComponent(id)}/log`, { headers: sessionHeaders(), signal });
    return res.ok ? res.text() : "";
  },
  clearProjectActionLogs: (projectId: number) =>
    request<{ deleted: number }>(`/instances/${projectId}/action-logs`, { method: "DELETE" }),
  cancelProjectAction: (projectId: number, actionId: string) =>
    request<{ ok: boolean }>(`/instances/${projectId}/actions/cancel`, { method: "POST", body: JSON.stringify({ actionId }) }),
  /** Cached branch list of the repository an instance deploys from (kept fresh by the GitHub poller); `refresh` forces a live GitHub fetch. */
  getProjectBranches: (projectId: number, refresh = false) =>
    request<ProjectBranchesResult>(`/instances/${projectId}/branches${refresh ? "?refresh=1" : ""}`),
  issueProjectDomainSsl: (projectId: number, domainId: number) =>
    requestActionStart(`/instances/${projectId}/domains/${domainId}/ssl/issue`),
  /** What a deploy would change (commits since the running revision, Compose diff). */
  getDeployPreview: (projectId: number, branch?: string | null) =>
    request<RevisionPreview>(`/instances/${projectId}/deploy-preview${branch ? `?branch=${encodeURIComponent(branch)}` : ""}`),
  /** What a rollback would change; no `deploymentId` previews the default target. */
  getRollbackPreview: (projectId: number, deploymentId?: number) =>
    request<RevisionPreview>(`/instances/${projectId}/rollback-preview${deploymentId ? `?deploymentId=${deploymentId}` : ""}`),
  getProjectDeploys: (projectId: number) =>
    request<ProjectDeploy[]>(`/instances/${projectId}/deploys`),
  listApiTokens: () => request<ApiToken[]>("/api-tokens"),
  listMcpTools: () => request<{ tools: McpToolInfo[] }>("/api-tokens/tools"),
  createApiToken: (name: string, expiresInDays: number | null, scope: "read" | "write" | "status" = "read", projectGroup: string | null = null, logs = false, actionLogs = false, dns?: { dnsReadConfirmed: boolean; dnsWriteConfirmed: boolean }) =>
    request<{ token: string; record: ApiToken }>("/api-tokens", { method: "POST", body: JSON.stringify({ name, expiresInDays, scope, projectGroup, logs, actionLogs, ...dns }) }),
  revokeApiToken: (id: number) => request<void>(`/api-tokens/${id}`, { method: "DELETE" }),
  getOAuthRequest: (id: string) => request<OAuthRequestInfo>(`/oauth/requests/${encodeURIComponent(id)}`),
  approveOAuthRequest: (id: string, grant: { scope: "read" | "write"; logs: boolean; actionLogs: boolean; projectGroup: string | null; confirmHost?: string }) =>
    request<{ redirectUrl: string }>(`/oauth/requests/${encodeURIComponent(id)}/approve`, { method: "POST", body: JSON.stringify(grant) }),
  denyOAuthRequest: (id: string) => request<{ redirectUrl: string }>(`/oauth/requests/${encodeURIComponent(id)}/deny`, { method: "POST" }),
  listOAuthConnections: () => request<OAuthConnection[]>("/oauth/connections"),
  disconnectOAuthApp: (id: number) => request<void>(`/oauth/connections/${id}`, { method: "DELETE" }),
  getStatusStream: () => request<StatusStreamInfo>("/status-stream"),
  setStatusStream: (enabled: boolean) => request<StatusStreamInfo>("/status-stream", { method: "PUT", body: JSON.stringify({ enabled }) }),
  getProjectDeploymentRevisions: (projectId: number) =>
    request<ProjectDeploymentRevision[]>(`/instances/${projectId}/deployments`),
  /** Without `deploymentId`, the server picks the newest earlier revision not rolled back from. */
  rollbackProject: (projectId: number, deploymentId?: number) =>
    requestActionStart(`/instances/${projectId}/rollback`, deploymentId
      ? { method: "POST", body: JSON.stringify({ deploymentId }) }
      : undefined),
  getProjectLogs: (projectId: number, tail: number, service?: string) => {
    const params = new URLSearchParams({ tail: String(tail) });
    if (service) params.set("service", service);
    return request<{ ok: boolean; output: string }>(`/instances/${projectId}/logs?${params}`);
  },

  // Credentials
  listCredentials: () => request<Credential[]>("/credentials"),
  listVaultCredentials: () => request<VaultCredential[]>("/credentials?include=usage"),
  createCredential: (data: { type: "github" | "webhook" | "api_key" | "backblaze_b2" | "hostinger"; alias: string; username?: string; headerName?: string; secret: string; description?: string }) =>
    request<Credential>("/credentials", { method: "POST", body: JSON.stringify(data) }),
  setDefaultCredential: (id: number) =>
    request<Credential>(`/credentials/${id}/default`, { method: "POST" }),
  clearDefaultCredential: () =>
    request<void>("/credentials/default", { method: "DELETE" }),
  deleteCredential: (id: number) => request<void>(`/credentials/${id}`, { method: "DELETE" }),

  // System
  getSystem: () => request<SystemData>("/system"),
  getVersion: () => request<AppVersionInfo>("/system/version"),
  getSelfUpdateStatus: () => request<SelfUpdateStatus | null>("/system/update/status"),
  runSelfUpdate: (target: { sha: string; tag?: string; downgrade?: boolean }) =>
    request<SelfUpdateStatus>("/system/update", { method: "POST", body: JSON.stringify(target) }),
  getAppUpdateSummary: () => request<AppUpdateSummary | null>("/system/update/summary"),
  checkAppUpdate: () => request<AppUpdateCheck>("/system/update/check"),
  getUpdateConfig: () => request<SystemUpdateConfig>("/system/update-config"),
  updateUpdateConfig: (credentialId: number | null) =>
    request<SystemUpdateConfig>("/system/update-config", { method: "PUT", body: JSON.stringify({ credentialId }) }),
  getHardeningDefaults: () => request<HardeningDefaults>("/system/hardening-defaults"),
  updateHardeningDefaults: (values: HardeningDefaults) =>
    request<HardeningDefaults>("/system/hardening-defaults", { method: "PUT", body: JSON.stringify(values) }),
  setProjectComposePolicyEnforcement: (projectId: number, enforced: boolean) =>
    request<{ composePolicyEnforced: boolean }>(`/projects/${projectId}/compose-policy-enforcement`, { method: "PUT", body: JSON.stringify({ enforced }) }),
  rotateGithubCredentials: (input: { privateKey?: string; webhookSecret?: string }) =>
    request<{ privateKey: boolean; webhookSecret: boolean }>("/github-app/credentials", { method: "PUT", body: JSON.stringify(input) }),
  setProjectGithubDeployOn: (projectId: number, mode: "push" | "ci" | "release") =>
    request<{ githubDeployOn: "push" | "ci" | "release" }>(`/instances/${projectId}/github-deploy-on`, { method: "PUT", body: JSON.stringify({ mode }) }),
  scanGithubInstallation: (installationId: number) =>
    request<{ entries: GithubScanEntry[]; truncated: boolean; warning: string }>("/github-app/import/scan", { method: "POST", body: JSON.stringify({ installationId }) }),
  importGithubRepositories: (installationId: number, repositoryIds: number[]) =>
    request<{ outcomes: GithubImportOutcome[] }>("/github-app/import", { method: "POST", body: JSON.stringify({ installationId, repositoryIds }) }),
  getGithubDeliveries: (binding?: { installationId: number; repositoryId: number }) =>
    request<{ deliveries: GithubDelivery[] }>(`/github-app/deliveries${buildQuery(binding ?? {})}`),
  replayGithubDelivery: (deliveryId: string) =>
    request<{ status: string; deliveries: GithubDelivery[] }>(`/github-app/deliveries/${encodeURIComponent(deliveryId)}/replay`, { method: "POST" }),
  getGithubRepositories: () =>
    request<{ repositories: { repositoryId: number; installationId: number; fullName: string; defaultBranch: string | null; isPrivate: boolean }[] }>("/github-app/repositories"),
  inspectGithubRepository: (installationId: number, repositoryId: number, branch: string) =>
    request<GithubRepositoryInspection>(`/github-app/repositories/${repositoryId}/inspect?installationId=${installationId}&branch=${encodeURIComponent(branch)}`),
  setProjectGithubAuth: (projectId: number, input: { mode: "app" | "token"; installationId?: number; repositoryId?: number }) =>
    request<{ githubAuthMode: "app" | null; githubInstallationId?: number; githubRepositoryId?: number }>(`/projects/${projectId}/github-auth`, { method: "PUT", body: JSON.stringify(input) }),
  renameProjectHostname: (projectId: number, domainId: number, input: { domain?: string; managedDomainId?: number; label?: string; canonical?: "apex" | "www"; allowHttp: boolean }) =>
    requestActionStart(`/instances/${projectId}/domains/${domainId}/rename`, { method: "POST", body: JSON.stringify({ ...input, background: true }) }),
  getManagedDomains: () => request<{ domains: ManagedDomain[] }>("/domains"),
  getHostnames: () => request<{ hostnames: HostnameOverview[] }>("/domains/hostnames"),
  addManagedDomain: (name: string, isDefault = false) =>
    request<{ domain: ManagedDomain; domains: ManagedDomain[] }>("/domains", { method: "POST", body: JSON.stringify({ name, isDefault }) }),
  setDefaultManagedDomain: (id: number) =>
    request<{ domains: ManagedDomain[] }>(`/domains/${id}`, { method: "PATCH", body: JSON.stringify({ isDefault: true }) }),
  removeManagedDomain: (id: number) => request<{ domains: ManagedDomain[] }>(`/domains/${id}`, { method: "DELETE" }),
  addManagedProjectDomain: (projectId: number, input: { managedDomainId: number; label: string; canonical?: "apex" | "www"; service: string; containerPort: number; allowHttp?: boolean }) =>
    request<ProjectDomain & { sslActionId?: string }>(`/instances/${projectId}/domains`, { method: "POST", body: JSON.stringify(input) }),
  getGithubSettings: () => request<GithubSettings>("/github-app"),
  startGithubManifest: (input: { modules: string[]; owner: string; isPublic: boolean }) =>
    request<GithubManifestStart>("/github-app/manifest/start", { method: "POST", body: JSON.stringify(input) }),
  startGithubLink: () => request<{ authorizeUrl: string }>("/github-app/link/start", { method: "POST" }),
  syncGithubInstallations: () => request<{ installations: GithubInstallation[] }>("/github-app/installations/sync", { method: "POST" }),
  refreshGithubInstallation: (installationId: number) =>
    request<{ repositories: number }>(`/github-app/installations/${installationId}/refresh`, { method: "POST" }),
  forgetGithubApp: () => request<void>("/github-app", { method: "DELETE" }),
  setProjectIngressIsolation: (projectId: number, enabled: boolean, retryCleanup = false) =>
    request<IngressIsolationResult>(`/instances/${projectId}/ingress-isolation`, { method: "PUT", body: JSON.stringify({ enabled, retryCleanup }) }),
  getProjectIngressHealth: (projectId: number) => request<IngressHealth>(`/instances/${projectId}/ingress-health`),
  getNetworkHeadroom: () => request<NetworkHeadroom>("/system/network-headroom"),
  getNetworks: () => request<NetworkOverview>("/system/networks"),
  removeNetworks: (names: string[], expectedNetworkIds?: string[]) =>
    request<{ results: NetworkRemoval[] }>("/system/networks/remove", { method: "POST", body: JSON.stringify({ names, expectedNetworkIds }) }),
  getPower: () => request<{ state: PowerState; preflight: PowerPreflight }>("/system/power"),
  rebootHost: (input: { delayMinutes: number; confirm: string; interruptActions: boolean }) =>
    request<{ state: PowerState; preflight: PowerPreflight }>("/system/power/reboot", { method: "POST", body: JSON.stringify(input) }),
  cancelHostReboot: () => request<{ state: PowerState }>("/system/power/cancel", { method: "POST" }),
  getProjectEnforcement: () => request<{ projects: ProjectEnforcement[] }>("/system/project-enforcement"),
  getProjectNetworkGroup: (projectId: number) => request<NetworkGroupView>(`/instances/${projectId}/network-group`),
  setProjectNetworkGroup: (projectId: number, group: string, services: string[]) =>
    request<NetworkGroupView>(`/instances/${projectId}/network-group`, { method: "PUT", body: JSON.stringify({ group, services }) }),
  setProjectHardening: (projectId: number, enabled: boolean) =>
    request<{ hardenedDefaults: boolean }>(`/projects/${projectId}/hardening`, { method: "PUT", body: JSON.stringify({ enabled }) }),
  getDockerStorageThresholds: () => request<DockerStorageThresholds>("/system/docker/storage-thresholds"),
  updateDockerStorageThresholds: (thresholds: DockerStorageThresholds) =>
    request<DockerStorageThresholds>("/system/docker/storage-thresholds", { method: "PUT", body: JSON.stringify(thresholds) }),
  reloadNginx: () => request<{ ok: boolean; output: string; validationOk?: boolean }>("/system/nginx/reload", { method: "POST", body: JSON.stringify({ current: true }) }),
  applyNginx: () => requestActionStart("/system/nginx/apply"),
  updateNginxAppConfig: (data: { enabled: boolean; domain: string; allowHttp: boolean }) =>
    requestActionStart("/system/nginx/app", { method: "PUT", body: JSON.stringify(data) }),
  getSystemActions: () => request<SystemActionsSnapshot>("/system/actions"),
  getNginxDocument: (kind: NginxDocumentKind) =>
    request<NginxDocument>(`/system/nginx/files/${kind}`),
  updateNginxTemplate: (kind: Extract<NginxDocumentKind, "general" | "project">, content: string) =>
    request<NginxDocument>(`/system/nginx/files/${kind}`, {
      method: "PUT",
      body: JSON.stringify({ content }),
    }),
  composeAction: (stack: string, action: "up" | "down" | "build") =>
    request<ComposeActionResult>(`/system/docker/compose/${encodeURIComponent(stack)}/${action}`, { method: "POST" }),
  pruneDockerBuildCache: () => requestActionStart("/system/docker/prune"),
  getDockerContainerLogs: (containerId: string, lines = 200) =>
    request<DockerContainerLogsResult>(
      `/system/docker/containers/${encodeURIComponent(containerId)}/logs${buildQuery({ lines })}`
    ),
  certbotAction: (domain: string, action: "issue" | "renew" | "delete") =>
    requestActionStart(`/system/certbot/${encodeURIComponent(domain)}/${action}`),
  updateCertbotEmail: (email: string) =>
    request<CertbotEmailConfig>("/system/certbot/email", {
      method: "PUT",
      body: JSON.stringify({ email }),
    }),
  // GitHub Poller
  getGithubPollerConfig: () => request<GitHubPollerConfig>("/github-poller"),
  updateGithubPollerConfig: (data: { enabled?: boolean; credentialId?: number | null; pollIntervalS?: number; webhookSafetyCheck?: boolean }) =>
    request<GitHubPollerConfig>("/github-poller", { method: "PUT", body: JSON.stringify(data) }),
  triggerGithubPoll: () => request<{ ok: boolean }>("/github-poller/poll", { method: "POST" }),

  // Admin
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>("/admin/change-password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  // Notifications
  getNotificationConfig: () => request<NotificationConfig>("/notifications"),
  updateNotificationConfig: (data: {
    enabled?: boolean;
    provider?: string;
    credentialId?: number | null;
    fromAddress?: string;
    toAddress?: string;
  }) => request<NotificationConfig>("/notifications", { method: "PUT", body: JSON.stringify(data) }),
  testNotification: () => request<{ ok: boolean }>("/notifications/test", { method: "POST" }),
  getNotificationLogs: (channel?: NotificationLogEntry["channel"]) =>
    request<NotificationLogEntry[]>(`/notifications/logs${channel ? `?${new URLSearchParams({ channel })}` : ""}`),
  getPushConfig: () => request<PushConfig>("/notifications/push/config"),
  getPushStatus: () => request<PushStatus>("/notifications/push/status"),
  resolvePushBrowser: (data: PushSubscriptionJSON) => request<PushBrowser | null>("/notifications/push/subscriptions/resolve", { method: "POST", body: JSON.stringify(data) }),
  updatePushConfig: (data: Pick<PushConfig, "enabled" | "subject" | "events">) =>
    request<PushConfig>("/notifications/push/config", { method: "PUT", body: JSON.stringify(data) }),
  listPushBrowsers: () => request<PushBrowser[]>("/notifications/push/subscriptions"),
  savePushBrowser: (data: PushSubscriptionJSON & { label: string }) =>
    request<PushBrowser>("/notifications/push/subscriptions", { method: "POST", body: JSON.stringify(data) }),
  removePushBrowser: (id: number) => request<{ ok: boolean }>(`/notifications/push/subscriptions/${id}`, { method: "DELETE" }),
  testPush: (subscriptionId?: number) => request<PushTestResult>("/notifications/push/test", {
    method: "POST", body: JSON.stringify({ subscriptionId }),
  }),

  // Metrics
  getMetrics: (days?: number, projectIds?: number[], hours?: number) => request<MetricsData>(`/metrics${buildQuery({ days: days ?? "", hours: hours ?? "", projects: projectIds?.join(",") ?? "" })}`),
  getNginxMetrics: (params?: { period?: string; excludeServerIp?: boolean; excludeHealthChecks?: boolean; excludeHost?: string; hosts?: string; workloadOnly?: boolean }) =>
    request<NginxMetrics>(`/metrics/nginx${buildQuery(params ?? {})}`),
  getNginxLogEntries: (params?: { period?: string; excludeServerIp?: boolean; excludeHealthChecks?: boolean; excludeHost?: string; host?: string; hosts?: string; workloadOnly?: boolean; limit?: number }) =>
    request<NginxLogEntriesResult>(`/metrics/nginx/requests${buildQuery(params ?? {})}`),
  clearNginxLogs: () => request<{ ok: boolean }>("/metrics/nginx/clear", { method: "POST" }),

  // Hardware
  getHardware: (hours?: number) => request<HardwareData>(`/hardware${buildQuery({ hours: hours ?? "" })}`),

  // Project resource usage (per docker compose stack)
  getProjectResources: (projectId: number, hours?: number) =>
    request<ProjectResourceData>(`/instances/${projectId}/resources${buildQuery({ hours: hours ?? "" })}`),
  getProjectResourcesSummary: (hours?: number) =>
    request<ProjectResourceSummary>(`/instances/resources-summary${buildQuery({ hours: hours ?? "" })}`),
  getProjectResourcesTimeseries: (params: { hours?: number; metric: ResourceMetric; projectIds?: number[] }) =>
    request<ProjectResourcesTimeseries>(`/instances/resources-timeseries${buildQuery({
      hours: params.hours ?? "",
      metric: params.metric,
      projectIds: params.projectIds && params.projectIds.length > 0 ? params.projectIds.join(",") : "",
    })}`),
  // Peers (Stackport Control)
  getPeers: () => request<PeersOverview>("/peers"),
  renameSelf: (name: string) => request<{ id: string; name: string }>("/peers/self", { method: "PUT", body: JSON.stringify({ name }) }),
  issuePairingCode: (input: { endpoint: string; fingerprint: string | null; grants: string[]; ttlMinutes: number }) =>
    request<PairingCodeResult>("/peers/pairing-codes", { method: "POST", body: JSON.stringify(input) }),
  registerPeer: (code: string) => request<PeerTarget>("/peers/targets", { method: "POST", body: JSON.stringify({ code }) }),
  refreshPeer: (id: number) => request<{ state: string; message?: string }>(`/peers/targets/${id}/refresh`, { method: "POST" }),
  rotatePeerKey: (id: number) => request<void>(`/peers/targets/${id}/rotate-key`, { method: "POST" }),
  removePeer: (id: number) => request<{ notified: boolean }>(`/peers/targets/${id}`, { method: "DELETE" }),
  revokeController: (id: number) => request<void>(`/peers/controllers/${id}`, { method: "DELETE" }),
  getLocalSummary: () => request<{ summary: StatusSummary | null }>("/peers/local-summary"),
  getLocalStatus: (signal: AbortSignal) => request<LocalStatusReport>("/peers/local-status", { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) }),
  /** The one door to another instance's project API, through this instance. The peer decides what exists for us and what we may do, and answers with its own status and body. */
  peerRequest: <T>(peerId: number, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, operationId?: string) =>
    request<T>(`/peers/targets/${peerId}/api${path}`, {
      method,
      ...(method !== "GET" ? { body: JSON.stringify(body ?? {}), headers: { "X-Operation-Id": operationId ?? newOperationId() } } : {}),
    }),
  /** A peer's stored action output, which is text, not JSON. */
  peerActionLog: async (peerId: number, actionId: string): Promise<string> => {
    const res = await fetch(`/api/peers/targets/${peerId}/api/actions/${actionId}/log`, { headers: sessionHeaders() });
    if (!res.ok) throw new ApiError(res.status, "Couldn't read the output");
    return res.text();
  },
  getPeerStatus: (peerId: number) => request<PeerRead<PeerStatusReport>>(`/peers/targets/${peerId}/status`),
  getPeerProjects: (peerId: number) => request<PeerRead<{ projects: RemoteProject[] }>>(`/peers/targets/${peerId}/projects`),
  getPeerProject: (peerId: number, projectId: number) => request<PeerRead<RemoteProjectDetail>>(`/peers/targets/${peerId}/projects/${projectId}`),
  getPeerProjectDeploys: (peerId: number, projectId: number) => request<PeerRead<{ deploys: RemoteDeploy[] }>>(`/peers/targets/${peerId}/projects/${projectId}/deploys`),
  getPeerProjectLogs: (peerId: number, projectId: number, tail: number) => request<PeerRead<{ ok: boolean; output: string }>>(`/peers/targets/${peerId}/projects/${projectId}/logs?tail=${tail}`),
  forgetController: (id: number) => request<void>(`/peers/controllers/${id}/record`, { method: "DELETE" }),
  // Moving a project between instances
  getFullBackups: () => request<{ backups: FullBackupView[] }>("/backup/full"),
  getFullBackup: (id: string) => request<FullBackupView>(`/backup/full/${id}`),
  startFullBackup: (passphrase: string) => request<FullBackupView>("/backup/full", { method: "POST", body: JSON.stringify({ passphrase }) }),
  deleteFullBackup: (id: string) => request<{ ok: boolean }>(`/backup/full/${id}`, { method: "DELETE" }),
  cancelFullBackup: (id: string) => request<{ ok: boolean }>(`/backup/full/${id}/cancel`, { method: "POST" }),
  fullBackupDownloadUrl: (id: string) => `/api/backup/full/${id}/download`,
  getScheduledBackups: () => request<ScheduledBackupStatus>("/backup/scheduled"),
  updateBackupSchedule: (settings: BackupScheduleUpdate) =>
    request<BackupScheduleSettings>("/backup/scheduled/settings", { method: "PATCH", body: JSON.stringify(settings) }),
  getProjectBackupSettings: () => request<{ projects: ProjectBackupSettingsView[]; postgresDumpCommand: string }>("/backup/scheduled/projects"),
  saveProjectBackupSettings: (projectId: number, settings: ProjectBackupSettings) =>
    request<ProjectBackupSettingsView>(`/backup/scheduled/projects/${projectId}`, { method: "PUT", body: JSON.stringify(settings) }),
  runScheduledBackup: (scope: ScheduledBackupScope) =>
    request<ScheduledBackupRun>("/backup/scheduled/run", { method: "POST", body: JSON.stringify({ scope }) }),
  testBackupDestination: (provider: string, destination: BackupDestination) =>
    request<{ ok: true; verified: "list" | "list-and-write" }>(`/backup/external/${encodeURIComponent(provider)}/test`, {
      method: "POST", body: JSON.stringify({ destination }),
    }),
  getProjectBackups: () => request<ProjectBackupStatus>("/backup/scheduled/project-backups"),
  saveProjectBackupSchedule: (projectId: number, schedule: ProjectBackupScheduleInput) =>
    request<ProjectBackupSchedule>(`/backup/scheduled/projects/${projectId}/schedule`, { method: "PUT", body: JSON.stringify(schedule) }),
  runProjectBackup: (projectId: number) => request<ProjectBackupRun>(`/backup/scheduled/projects/${projectId}/run`, { method: "POST" }),
  retryProjectBackupUpload: (id: string) => request<{ ok: true }>(`/backup/scheduled/project-runs/${encodeURIComponent(id)}/retry-upload`, { method: "POST" }),
  restoreProjectBackup: (id: string, name: string) =>
    request<{ ok: true }>(`/backup/scheduled/project-runs/${encodeURIComponent(id)}/restore`, { method: "POST", body: JSON.stringify({ name }) }),
  projectBackupDownloadUrl: (id: string) => `/api/backup/scheduled/project-runs/${encodeURIComponent(id)}/download`,
  retryBackupUpload: (id: string) => request<{ ok: true }>(`/backup/scheduled/${encodeURIComponent(id)}/retry-upload`, { method: "POST" }),
  scheduledBackupDownloadUrl: (id: string) => `/api/backup/scheduled/${encodeURIComponent(id)}/download`,
  getRestoreStatus: () => request<RestoreStatus>("/backup/restore"),
  getLocalBackupSources: () => request<LocalBackupSource[]>("/backup/restore/sources"),
  selectLocalBackup: (source: LocalBackupSource) => request<{ size: number }>("/backup/restore/local", { method: "POST", body: JSON.stringify({ kind: source.kind, id: source.id }) }),
  listExternalBackups: (provider: string, revision: string, cursor?: string) => {
    const search = new URLSearchParams({ revision });
    if (cursor) search.set("cursor", cursor);
    return request<{ objects: RemoteBackupObject[]; cursor: string | null }>(`/backup/external/${encodeURIComponent(provider)}/objects?${search}`);
  },
  externalBackupDownloadUrl: (provider: string, key: string, revision: string) =>
    `/api/backup/external/${encodeURIComponent(provider)}/download?${new URLSearchParams({ key, revision })}`,
  selectExternalBackup: (provider: string, key: string, revision: string) => request<{ size: number }>(
    `/backup/restore/external/${encodeURIComponent(provider)}`, { method: "POST", body: JSON.stringify({ key, revision }) }),
  inspectRestore: (passphrase: string) => request<RestorePreview>("/backup/restore/inspect", { method: "POST", body: JSON.stringify({ passphrase }) }),
  confirmRestore: (input: { previewId: string; passphrase: string; mode: "recover" | "clone"; confirm: string }) => request<{ launched: true }>("/backup/restore/confirm", { method: "POST", body: JSON.stringify(input) }),
  finishRestoreProjects: (passphrase: string) => request<unknown>("/backup/restore/projects", { method: "POST", body: JSON.stringify({ passphrase }) }),
  cancelRestore: () => request<{ ok: boolean }>("/backup/restore", { method: "DELETE" }),
  getMoves: () => request<{ moves: MoveRun[] }>("/peers/moves"),
  getMove: (id: string) => request<MoveRun>(`/peers/moves/${id}`),
  getMoveGithubAuth: (target: MoveEndpoint, repo: string) => request<MoveGithubAuth>(`/peers/moves/github-auth/${target.kind === "local" ? "local" : target.peerId}?repo=${encodeURIComponent(repo)}`),
  getMoveDomains: (target: MoveEndpoint) => request<MoveDomains>(`/peers/moves/domains/${target.kind === "local" ? "local" : target.peerId}`),
  startMove: (input: { source: MoveEndpoint; target: MoveEndpoint; projectId: number; projectName: string; githubRepo?: string | null; auth?: MoveAuth | null; name: string; domains: { domain: string; from?: string; service?: string; containerPort?: number | null }[] }) =>
    request<MoveRun>("/peers/moves", { method: "POST", body: JSON.stringify(input) }),
  confirmMove: (id: string) => request<MoveRun>(`/peers/moves/${id}/confirm`, { method: "POST" }),
  abortMove: (id: string) => request<MoveRun>(`/peers/moves/${id}/abort`, { method: "POST" }),
};
