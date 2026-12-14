import { getDatabase } from "../../config/database";
import { assertRouteDoesNotClaimCertificate, certificateRouteAliases } from "./certificates/claims";
import { DOMAIN_RE } from "./domainName";
import { getNginxAppConfig } from "./nginx/appConfig";

export interface ProjectDomain {
  id: number;
  projectId: number;
  domain: string;
  useSsl: boolean;
  /** Compose service name this domain routes to — Phase 1.7's domain -> service ->
   *  container_port model (replaces the old single project.internalPort). Empty
   *  string means this row predates the migration and hasn't been reconfigured yet. */
  service: string;
  containerPort: number | null;
  /** Null leaves the shared proxy's default unchanged. */
  maxRequestBodyBytes: number | null;
  /** The managed base domain and label this hostname was made from; null for an unmanaged hostname. */
  managedDomainId: number | null;
  /** `@` for the bare domain, otherwise the label in front of the base domain. */
  label: string | null;
  /** A `www.` hostname that is the canonical name: the bare domain redirects to it. */
  redirectApex: boolean;
  createdAt: string;
  updatedAt: string;
}

interface ProjectDomainRow {
  id: number;
  project_id: number;
  domain: string;
  use_ssl: number;
  service: string;
  container_port: number | null;
  max_request_body_bytes: number | null;
  managed_domain_id?: number | null;
  label?: string | null;
  redirect_apex?: number | null;
  created_at: string;
  updated_at: string;
}

export class ProjectDomainError extends Error {
  constructor(public readonly statusCode: number, message: string) {
    super(message);
    this.name = "ProjectDomainError";
  }
}

function rowToProjectDomain(row: ProjectDomainRow): ProjectDomain {
  return {
    id: row.id,
    projectId: row.project_id,
    domain: row.domain,
    useSsl: !!row.use_ssl,
    service: row.service,
    containerPort: row.container_port,
    maxRequestBodyBytes: row.max_request_body_bytes ?? null,
    managedDomainId: row.managed_domain_id ?? null,
    label: row.label ?? null,
    redirectApex: row.redirect_apex === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listProjectDomains(projectId: number): ProjectDomain[] {
  const rows = getDatabase()
    .prepare("SELECT * FROM project_domains WHERE project_id = ? ORDER BY id ASC")
    .all(projectId) as ProjectDomainRow[];
  return rows.map(rowToProjectDomain);
}

/** Bulk-loads every routable project's domains in one query, keyed by project id —
 *  used by configWriter.ts/healthChecker.ts instead of one query per project. */
export function listAllRoutableProjectDomains(): Map<number, ProjectDomain[]> {
  const rows = getDatabase()
    .prepare("SELECT * FROM project_domains ORDER BY id ASC")
    .all() as ProjectDomainRow[];
  const byProject = new Map<number, ProjectDomain[]>();
  for (const row of rows) {
    const domain = rowToProjectDomain(row);
    const list = byProject.get(domain.projectId);
    if (list) list.push(domain);
    else byProject.set(domain.projectId, [domain]);
  }
  return byProject;
}

/** Attaches each project's domains for client-facing responses (the list/get project
 *  routes, and the "projects" WS channel push) — a DTO-assembly step, deliberately not
 *  part of rowToProject/the core Project entity, since most internal callers (the
 *  deploy pipeline's getProjectById, in particular) fetch a project far more often
 *  than they need its domains and shouldn't pay for the extra query. */
export function attachDomains<T extends { id: number }>(projects: T[]): (T & { domains: ProjectDomain[] })[] {
  const byProject = listAllRoutableProjectDomains();
  return projects.map((project) => ({ ...project, domains: byProject.get(project.id) ?? [] }));
}

/** Resolves the domain selected for project health checks. The first domain is a
 *  compatibility fallback for records created before explicit selection existed. */
export function getProjectHealthCheckDomain(projectId: number, preferredDomainId: number | null): ProjectDomain | null {
  if (preferredDomainId !== null) {
    const preferred = getProjectDomain(projectId, preferredDomainId);
    if (preferred) return preferred;
  }
  return listProjectDomains(projectId)[0] ?? null;
}

/** Ensures a project's stored health-check selection points to one of its domains. */
export function reconcileProjectHealthCheckDomain(projectId: number): number | null {
  const db = getDatabase();
  const project = db.prepare("SELECT health_check_domain_id FROM projects WHERE id = ?").get(projectId) as
    | { health_check_domain_id: number | null }
    | undefined;
  if (!project) return null;

  const selected = getProjectHealthCheckDomain(projectId, project.health_check_domain_id);
  const selectedId = selected?.id ?? null;
  if (selectedId !== project.health_check_domain_id) {
    db.prepare("UPDATE projects SET health_check_domain_id = ?, updated_at = ? WHERE id = ?")
      .run(selectedId, new Date().toISOString(), projectId);
  }
  return selectedId;
}

/** Distinct compose service names this project's domains actually route to — the set
 *  of services that need to join the shared stackport-proxy network so nginx can
 *  reach them by name (composeNetworking.ts). Empty/unconfigured routes (service
 *  still "") are excluded — nothing to attach yet. */
export function listRoutedServiceNames(projectId: number): string[] {
  const rows = getDatabase()
    .prepare(`SELECT service FROM project_domains WHERE project_id = ? AND service <> ''
              UNION SELECT service FROM tcp_exposures WHERE project_id = ? AND service <> ''
              UNION SELECT json_extract(pending_spec, '$.service') AS service FROM tcp_exposures WHERE project_id = ? AND pending_spec IS NOT NULL
              ORDER BY service`)
    .all(projectId, projectId, projectId) as { service: string }[];
  return rows.map((row) => row.service);
}

export function parseDomainName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed && DOMAIN_RE.test(trimmed) ? trimmed : null;
}

export function ensureDomainAvailable(domain: string, exceptDomainId?: number, projectId?: number, aliases?: string[]): void {
  const db = getDatabase();
  try { assertRouteDoesNotClaimCertificate(db, domain, projectId, aliases); }
  catch (err) { throw new ProjectDomainError(409, (err as Error).message); }
  const existing = exceptDomainId === undefined
    ? db.prepare("SELECT project_id FROM project_domains WHERE lower(domain) = lower(?)").get(domain)
    : db.prepare("SELECT project_id FROM project_domains WHERE lower(domain) = lower(?) AND id <> ?").get(domain, exceptDomainId);
  if (existing) throw new ProjectDomainError(409, "domain is already used by another project");

  // The bare domain of a hostname that is canonical on www is already answered (by a redirect).
  const redirected = db.prepare("SELECT domain FROM project_domains WHERE redirect_apex = 1 AND lower(domain) = lower(?) AND id <> ?").get(`www.${domain}`, exceptDomainId ?? -1) as { domain: string } | undefined;
  if (redirected) throw new ProjectDomainError(409, `${domain} redirects to ${redirected.domain}, which another project uses as its canonical name.`);

  const appNginx = getNginxAppConfig();
  if (appNginx.enabled && appNginx.domain && domain.toLowerCase() === appNginx.domain.toLowerCase()) {
    throw new ProjectDomainError(409, "domain is reserved for StackPort app publishing");
  }
}

const SERVICE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

/** Format-only validation (safe characters, not a shell/argv-injection vector) —
 *  confirming the name is an actual service in the project's compose file is the
 *  caller's job (routes/projects.ts, which already has serviceExistsInCompose from
 *  projectDeploy.ts) so this module doesn't need a cross-import into the deploy
 *  pipeline just for that one check. */
export function parseServiceName(value: unknown): string | null {
  return typeof value === "string" && SERVICE_NAME_RE.test(value) ? value : null;
}

export function parseContainerPort(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : null;
}

export function addProjectDomain(
  projectId: number,
  domainInput: unknown,
  useSsl = false,
  service = "",
  containerPort: number | null = null,
  managed?: { managedDomainId: number; label: string; redirectApex?: boolean }
): ProjectDomain {
  const domain = parseDomainName(domainInput);
  if (!domain) throw new ProjectDomainError(400, "domain must be a valid hostname (e.g. myapp.example.com)");
  ensureDomainAvailable(domain, undefined, projectId, certificateRouteAliases(domain, managed?.label ?? null, managed?.redirectApex));

  const db = getDatabase();
  const now = new Date().toISOString();
  const result = db.prepare(
    "INSERT INTO project_domains (project_id, domain, use_ssl, service, container_port, managed_domain_id, label, redirect_apex, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(projectId, domain, useSsl ? 1 : 0, service, containerPort, managed?.managedDomainId ?? null, managed?.label ?? null, managed?.redirectApex ? 1 : 0, now, now);
  const row = db.prepare("SELECT * FROM project_domains WHERE id = ?").get(result.lastInsertRowid) as ProjectDomainRow;
  db.prepare("UPDATE projects SET health_check_domain_id = COALESCE(health_check_domain_id, ?), updated_at = ? WHERE id = ?")
    .run(row.id, now, projectId);
  return rowToProjectDomain(row);
}

/** Sets which compose service/container port a domain routes to — Phase 1.7's
 *  routing model. Separate from setProjectDomainSsl (which the SSL-issue flow drives
 *  through its own two-stage apply) since route target and SSL state change
 *  independently. */
export function setProjectDomainRoute(projectId: number, domainId: number, service: string, containerPort: number | null): ProjectDomain | null {
  const db = getDatabase();
  const now = new Date().toISOString();
  const result = db.prepare(
    "UPDATE project_domains SET service = ?, container_port = ?, updated_at = ? WHERE id = ? AND project_id = ?"
  ).run(service, containerPort, now, domainId, projectId);
  if (result.changes === 0) return null;
  const row = db.prepare("SELECT * FROM project_domains WHERE id = ? AND project_id = ?").get(domainId, projectId) as ProjectDomainRow;
  return rowToProjectDomain(row);
}

/** Bounded native policy: never accept arbitrary Nginx text or an unlimited (zero) request size. */
export const MAX_DOMAIN_REQUEST_BODY_BYTES = 1024 * 1024 * 1024;
export function parseDomainMaxRequestBodyBytes(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > MAX_DOMAIN_REQUEST_BODY_BYTES) {
    throw new ProjectDomainError(400, "maxRequestBodyBytes must be null or an integer from 1 to 1073741824");
  }
  return value;
}

export function setProjectDomainHttpIngress(projectId: number, domainId: number, value: unknown): ProjectDomain | null {
  const maxRequestBodyBytes = parseDomainMaxRequestBodyBytes(value);
  const db = getDatabase();
  const result = db.prepare("UPDATE project_domains SET max_request_body_bytes = ?, updated_at = ? WHERE id = ? AND project_id = ?")
    .run(maxRequestBodyBytes, new Date().toISOString(), domainId, projectId);
  return result.changes ? getProjectDomain(projectId, domainId) : null;
}

export function removeProjectDomain(projectId: number, domainId: number, replacementId?: number): boolean {
  const db = getDatabase();
  return db.transaction(() => {
    if (replacementId !== undefined) {
      db.prepare("UPDATE projects SET health_check_domain_id = ? WHERE id = ? AND health_check_domain_id = ?")
        .run(replacementId, projectId, domainId);
    }
    const result = db.prepare("DELETE FROM project_domains WHERE id = ? AND project_id = ?").run(domainId, projectId);
    if (result.changes > 0) reconcileProjectHealthCheckDomain(projectId);
    return result.changes > 0;
  })();
}

export function setProjectDomainSsl(projectId: number, domainId: number, useSsl: boolean): ProjectDomain | null {
  const db = getDatabase();
  const now = new Date().toISOString();
  const result = db.prepare(
    "UPDATE project_domains SET use_ssl = ?, updated_at = ? WHERE id = ? AND project_id = ?"
  ).run(useSsl ? 1 : 0, now, domainId, projectId);
  if (result.changes === 0) return null;
  const row = db.prepare("SELECT * FROM project_domains WHERE id = ? AND project_id = ?").get(domainId, projectId) as ProjectDomainRow;
  return rowToProjectDomain(row);
}

export function getProjectDomain(projectId: number, domainId: number): ProjectDomain | null {
  const row = getDatabase()
    .prepare("SELECT * FROM project_domains WHERE id = ? AND project_id = ?")
    .get(domainId, projectId) as ProjectDomainRow | undefined;
  return row ? rowToProjectDomain(row) : null;
}

/** Raw data is local-admin only; never attach it to the public ProjectDomain DTO. */
export interface DomainRawNginx { extraConfig: string | null; extraBlocks: string | null }
function rawText(value: unknown, limit: number, name: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new ProjectDomainError(400, `${name} must be a string or null`);
  const normalized = value.replace(/\r\n/g, "\n").trim();
  if (normalized.length > limit || normalized.includes("\0")) throw new ProjectDomainError(400, `${name} exceeds its allowed size or contains a NUL character`);
  return normalized || null;
}
export function parseDomainRawNginx(extraConfig: unknown, extraBlocks: unknown): DomainRawNginx {
  const config = rawText(extraConfig, 4000, "extraConfig");
  const blocks = rawText(extraBlocks, 8000, "extraBlocks");
  if (config && /\bclient_max_body_size\b/.test(config)) {
    throw new ProjectDomainError(400, "Set the request body limit through HTTP ingress, not extra directives.");
  }
  return { extraConfig: config, extraBlocks: blocks };
}
export function getProjectDomainRawNginx(projectId: number, domainId: number): DomainRawNginx | null {
  const row = getDatabase().prepare("SELECT nginx_extra_config AS extraConfig, nginx_extra_blocks AS extraBlocks FROM project_domains WHERE project_id = ? AND id = ?").get(projectId, domainId) as DomainRawNginx | undefined;
  return row ?? null;
}
export function listDomainRawNginx(): Map<number, DomainRawNginx> {
  const rows = getDatabase().prepare("SELECT id, nginx_extra_config AS extraConfig, nginx_extra_blocks AS extraBlocks FROM project_domains WHERE nginx_extra_config IS NOT NULL OR nginx_extra_blocks IS NOT NULL").all() as (DomainRawNginx & { id: number })[];
  return new Map(rows.map(({ id, extraConfig, extraBlocks }) => [id, { extraConfig, extraBlocks }]));
}
export function setProjectDomainRawNginx(projectId: number, domainId: number, input: DomainRawNginx): boolean {
  const value = parseDomainRawNginx(input.extraConfig, input.extraBlocks);
  return getDatabase().prepare("UPDATE project_domains SET nginx_extra_config = ?, nginx_extra_blocks = ?, updated_at = ? WHERE project_id = ? AND id = ?")
    .run(value.extraConfig, value.extraBlocks, new Date().toISOString(), projectId, domainId).changes > 0;
}
