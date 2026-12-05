import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { getDatabase } from "../../config/database";
import { getManagedDomain } from "../ingress/managedDomains";
import { auditLog } from "../../shared/logger";
import { isApiTokenActive } from "../identity/apiTokens";
import { activeHostinger } from "./settings";
import { DomainManagementError, type DnsChange, type DnsProvider, type DnsRecordSet } from "./provider";

export const DNS_WRITE_WARNING = "Possible danger. Use with extreme care.";
const CONFIRMATION_TTL = 5 * 60_000;
const TOKEN_PENDING_LIMIT = 10;
const TOKEN_CREATION_LIMIT = 20;
const TOKEN_QUEUE_LIMIT = 450;
const ADMIN_QUEUE_LIMIT = 50;

interface Zone {
  id: number; name: string; provider: string | null; enabled: number | null; revision: number | null;
}

export function listDnsZones(): { id: number; name: string; provider: string | null; enabled: boolean }[] {
  const rows = getDatabase().prepare(`SELECT d.id, d.name, z.provider, z.enabled, z.revision FROM managed_domains d
    LEFT JOIN dns_zones z ON z.domain_id = d.id ORDER BY d.name`).all() as Zone[];
  return rows.map(({ id, name, provider, enabled }) => ({ id, name, provider, enabled: Boolean(enabled) }));
}

export function setDnsZone(id: number, enabled: boolean): void {
  if (!getManagedDomain(id)) throw new DomainManagementError(404, "Managed domain not found.");
  if (enabled) activeHostinger();
  getDatabase().prepare(`INSERT INTO dns_zones (domain_id, provider, enabled) VALUES (?, 'hostinger', ?)
    ON CONFLICT (domain_id) DO UPDATE SET enabled = excluded.enabled, revision = revision + 1`).run(id, Number(enabled));
}

interface ActiveZone { name: string; provider: DnsProvider; version: string }
interface PendingChange { actor: string; tokenId: number | null; id: number; domain: string; version: string; change: DnsChange; previous: DnsRecordSet | null; expiresAt: number }
interface DnsPreview {
  confirmationId: string; domain: string; previous?: DnsRecordSet | null; change: DnsChange; warning: string;
  status?: "awaiting_admin_approval"; approveAt?: string;
}

function activeZone(id: number): ActiveZone {
  const row = getDatabase().prepare(`SELECT d.id, d.name, z.provider, z.enabled, z.revision FROM managed_domains d
    LEFT JOIN dns_zones z ON z.domain_id = d.id WHERE d.id = ?`).get(id) as Zone | undefined;
  if (!row) throw new DomainManagementError(404, "Managed domain not found.");
  if (!row.enabled) throw new DomainManagementError(409, "Enable DNS management for this domain first.");
  if (row.provider !== "hostinger") throw new DomainManagementError(409, "DNS provider is unavailable.");
  const { client, revision } = activeHostinger();
  return { name: row.name, provider: client, version: `${row.name}:${row.revision}:${revision}` };
}

function currentRecord(records: DnsRecordSet[], change: DnsChange): DnsRecordSet | null {
  const found = records.find(({ name, type }) => name.toLowerCase().replace(/\.$/, "") === change.name && type === change.type);
  return found ? { name: change.name, type: change.type, ttl: found.ttl, values: [...new Set(found.values)].sort() } : null;
}

export type DnsApprovalOutcome = "applied" | "unknown" | "conflict";

export class DnsManager {
  private readonly confirmations = new Map<string, PendingChange>();
  private readonly writing = new Set<number>();
  private readonly previewsInFlight = new Map<number | null, number>();
  private readonly tokenAttempts = new Map<number, { count: number; expiresAt: number }>();

  constructor(private readonly resolveZone: (id: number) => ActiveZone = activeZone) {}

  async list(id: number): Promise<DnsRecordSet[]> {
    const zone = this.resolveZone(id);
    const records = await zone.provider.list(zone.name);
    if (this.resolveZone(id).version !== zone.version) throw new DomainManagementError(409, "DNS settings changed during the request.");
    return records;
  }

  pendingApprovals(): (DnsPreview & { zoneId: number; requestedBy: string; expiresAt: number })[] {
    const approvals = [];
    this.purge();
    for (const [confirmationId, pending] of this.confirmations) {
      if (pending.tokenId === null) continue;
      approvals.push(structuredClone({ confirmationId, domain: pending.domain, previous: pending.previous, change: pending.change,
        warning: DNS_WRITE_WARNING, zoneId: pending.id, requestedBy: pending.actor, expiresAt: pending.expiresAt }));
    }
    return approvals;
  }

  private purge(): void {
    const now = Date.now();
    for (const [key, pending] of this.confirmations) {
      if (pending.expiresAt <= now || (pending.tokenId !== null && !isApiTokenActive(pending.tokenId))) this.confirmations.delete(key);
    }
    for (const [token, attempts] of this.tokenAttempts) if (attempts.expiresAt <= now) this.tokenAttempts.delete(token);
  }

  private reservePreview(tokenId: number | null): () => void {
    this.purge();
    const inFlight = this.previewsInFlight.get(tokenId) ?? 0;
    const pending = [...this.confirmations.values()];
    const tokenQueue = pending.filter((entry) => entry.tokenId !== null).length;
    const tokenInFlight = [...this.previewsInFlight].reduce((count, [id, value]) => id === null ? count : count + value, 0);
    if (tokenId === null) {
      if (pending.length - tokenQueue + inFlight >= ADMIN_QUEUE_LIMIT) throw new DomainManagementError(429, "Too many outstanding admin DNS previews.");
    } else {
      if (!isApiTokenActive(tokenId)) throw new DomainManagementError(403, "DNS request token is no longer active.");
      const ownPending = pending.filter((entry) => entry.tokenId === tokenId).length;
      if (tokenQueue + tokenInFlight >= TOKEN_QUEUE_LIMIT || ownPending + inFlight >= TOKEN_PENDING_LIMIT) {
        throw new DomainManagementError(429, "Too many outstanding DNS requests. Wait for approval or expiry.");
      }
      const attempts = this.tokenAttempts.get(tokenId) ?? { count: 0, expiresAt: Date.now() + CONFIRMATION_TTL };
      if (attempts.count >= TOKEN_CREATION_LIMIT) throw new DomainManagementError(429, "DNS request creation limit reached. Try again shortly.");
      attempts.count++;
      this.tokenAttempts.set(tokenId, attempts);
    }
    this.previewsInFlight.set(tokenId, inFlight + 1);
    return () => {
      const remaining = (this.previewsInFlight.get(tokenId) ?? 1) - 1;
      if (remaining === 0) this.previewsInFlight.delete(tokenId);
      else this.previewsInFlight.set(tokenId, remaining);
    };
  }

  async preview(id: number, actor: string, change: DnsChange, mayRead = true, tokenId: number | null = null): Promise<DnsPreview> {
    const release = this.reservePreview(tokenId);
    try {
      const zone = this.resolveZone(id);
      const previous = currentRecord(await this.list(id), change);
      if (change.operation === "delete" && !previous) throw new DomainManagementError(404, "DNS record set not found.");
      if (tokenId !== null && !isApiTokenActive(tokenId)) throw new DomainManagementError(403, "DNS request token is no longer active.");
      const confirmationId = randomUUID();
      this.confirmations.set(confirmationId, { actor, tokenId, id, domain: zone.name, version: zone.version, change: structuredClone(change), previous: structuredClone(previous), expiresAt: Date.now() + CONFIRMATION_TTL });
      return { confirmationId, domain: zone.name, ...(mayRead ? { previous } : {}), change, warning: DNS_WRITE_WARNING,
        ...(tokenId !== null ? { status: "awaiting_admin_approval", approveAt: "/settings/domains?domainTab=dns" } : {}) };
    } finally { release(); }
  }

  reject(id: number, adminActor: string, confirmationId: string): void {
    this.purge();
    const pending = this.confirmations.get(confirmationId);
    if (!pending || pending.id !== id || pending.tokenId === null) throw new DomainManagementError(409, "DNS request is no longer awaiting approval.");
    this.confirmations.delete(confirmationId);
    auditLog(adminActor, "dns.reject", pending.domain, "ok", { requestedBy: pending.actor, name: pending.change.name, type: pending.change.type });
  }

  private async reconcile(zone: ActiveZone, pending: PendingChange): Promise<DnsApprovalOutcome> {
    const desired = pending.change.operation === "delete" ? null : {
      name: pending.change.name, type: pending.change.type, ttl: pending.change.ttl, values: [...new Set(pending.change.values)].sort(),
    };
    let outcome: DnsApprovalOutcome = "unknown";
    for (const pause of [0, 250, 750]) {
      if (pause) await delay(pause);
      try {
        if (this.resolveZone(pending.id).version !== zone.version) return "unknown";
        const current = currentRecord(await this.list(pending.id), pending.change);
        if (JSON.stringify(current) === JSON.stringify(desired)) return "applied";
        outcome = JSON.stringify(current) === JSON.stringify(pending.previous) ? "unknown" : "conflict";
      } catch { /* A read failure leaves the outcome unknown until another read succeeds. */ }
    }
    return outcome;
  }

  /** Only the dashboard's authenticated admin route can apply a preview. */
  async approve(id: number, adminActor: string, confirmationId: string): Promise<{ outcome: DnsApprovalOutcome }> {
    const pending = this.confirmations.get(confirmationId);
    if (!pending || (pending.tokenId === null && pending.actor !== adminActor) || pending.id !== id || pending.expiresAt <= Date.now()) {
      throw new DomainManagementError(409, "DNS confirmation is invalid or expired. Preview the change again.");
    }
    if (this.writing.has(id)) throw new DomainManagementError(409, "Another DNS change is running for this zone.");
    this.confirmations.delete(confirmationId);
    this.writing.add(id);
    try {
      const zone = this.resolveZone(id);
      if (zone.version !== pending.version) throw new DomainManagementError(409, "DNS settings changed. Preview the change again.");
      const current = currentRecord(await this.list(id), pending.change);
      if (JSON.stringify(current) !== JSON.stringify(pending.previous)) throw new DomainManagementError(409, "The DNS record changed. Preview the change again.");
      if (pending.expiresAt <= Date.now() || (pending.tokenId !== null && !isApiTokenActive(pending.tokenId))) {
        throw new DomainManagementError(409, "The DNS request or its token expired or was revoked. Preview the change again.");
      }
      const details = { name: pending.change.name, type: pending.change.type, operation: pending.change.operation, requestedBy: pending.actor };
      let providerError = false;
      try { await zone.provider.apply(zone.name, pending.change); }
      catch { providerError = true; }
      const outcome = await this.reconcile(zone, pending);
      auditLog(adminActor, "dns.change", zone.name, outcome === "applied" ? "ok" : "fail", { ...details, outcome, providerError });
      return { outcome };
    } finally { this.writing.delete(id); }
  }
}

export const dnsManager = new DnsManager();
