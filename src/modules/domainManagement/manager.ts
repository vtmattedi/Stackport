import { randomUUID } from "node:crypto";
import { getDatabase } from "../../config/database";
import { getManagedDomain } from "../ingress/managedDomains";
import { auditLog } from "../../shared/logger";
import { isApiTokenActive } from "../identity/apiTokens";
import { activeHostinger } from "./settings";
import { DomainManagementError, type DnsChange, type DnsProvider, type DnsRecordSet } from "./provider";

export const DNS_WRITE_WARNING = "Possible danger. Use with extreme care.";
const CONFIRMATION_TTL = 5 * 60_000;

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
  return found ? { ...found, values: [...found.values].sort() } : null;
}

export class DnsManager {
  private readonly confirmations = new Map<string, PendingChange>();
  private readonly writing = new Set<number>();

  constructor(private readonly resolveZone: (id: number) => ActiveZone = activeZone) {}

  async list(id: number): Promise<DnsRecordSet[]> {
    const zone = this.resolveZone(id);
    const records = await zone.provider.list(zone.name);
    if (this.resolveZone(id).version !== zone.version) throw new DomainManagementError(409, "DNS settings changed during the request.");
    return records;
  }

  pendingApprovals(): (DnsPreview & { zoneId: number; requestedBy: string; expiresAt: number })[] {
    const approvals = [];
    for (const [confirmationId, pending] of this.confirmations) {
      if (pending.expiresAt <= Date.now() || (pending.tokenId !== null && !isApiTokenActive(pending.tokenId))) {
        this.confirmations.delete(confirmationId);
        continue;
      }
      if (pending.tokenId === null) continue;
      approvals.push(structuredClone({ confirmationId, domain: pending.domain, previous: pending.previous, change: pending.change,
        warning: DNS_WRITE_WARNING, zoneId: pending.id, requestedBy: pending.actor, expiresAt: pending.expiresAt }));
    }
    return approvals;
  }

  async preview(id: number, actor: string, change: DnsChange, mayRead = true, tokenId: number | null = null): Promise<DnsPreview> {
    const zone = this.resolveZone(id);
    const previous = currentRecord(await this.list(id), change);
    if (change.operation === "delete" && !previous) throw new DomainManagementError(404, "DNS record set not found.");
    const now = Date.now();
    for (const [key, pending] of this.confirmations) if (pending.expiresAt <= now) this.confirmations.delete(key);
    if (this.confirmations.size >= 500) throw new DomainManagementError(429, "Too many outstanding DNS confirmations.");
    const confirmationId = randomUUID();
    this.confirmations.set(confirmationId, { actor, tokenId, id, domain: zone.name, version: zone.version, change: structuredClone(change), previous: structuredClone(previous), expiresAt: now + CONFIRMATION_TTL });
    return { confirmationId, domain: zone.name, ...(mayRead ? { previous } : {}), change, warning: DNS_WRITE_WARNING,
      ...(tokenId !== null ? { status: "awaiting_admin_approval", approveAt: "/settings/domains" } : {}) };
  }

  /** Only the dashboard's authenticated admin route can apply a preview. */
  async approve(id: number, adminActor: string, confirmationId: string): Promise<{ applied: true }> {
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
      try {
        await zone.provider.apply(zone.name, pending.change);
        auditLog(adminActor, "dns.change", zone.name, "ok", details);
      } catch (error) {
        auditLog(adminActor, "dns.change", zone.name, "fail", details);
        throw error;
      }
      return { applied: true };
    } finally { this.writing.delete(id); }
  }
}

export const dnsManager = new DnsManager();
