import type Database from "better-sqlite3";
import { getDomain } from "tldts";

export function certificateRouteAliases(hostname: string, label: string | null = null, redirectApex = false): string[] {
  if (redirectApex && hostname.startsWith("www.")) return [hostname.slice(4)];
  if (!hostname.startsWith("www.") && (label === "@" || (label === null && getDomain(hostname) === hostname))) return [`www.${hostname}`];
  return [];
}

/** Check both exact claims and the apex/www aliases Stackport can generate. */
export function assertCertificateHostnameAvailable(db: Database.Database, hostname: string, projectId: number): void {
  const rows = db.prepare("SELECT domain, instance_id, label, redirect_apex FROM project_domains").all() as {
    domain: string; instance_id: number; label: string | null; redirect_apex: number;
  }[];
  const admin = db.prepare("SELECT 1 FROM app_meta WHERE key = 'nginx_app_domain' AND lower(value) = ?").get(hostname);
  const other = rows.some((row) => row.instance_id !== projectId && [row.domain, ...certificateRouteAliases(row.domain, row.label, !!row.redirect_apex)].includes(hostname));
  if (admin || other) throw new Error("Hostname is already reserved by Stackport or another project.");
}

export function assertRouteDoesNotClaimCertificate(db: Database.Database, hostname: string, projectId?: number, aliases = certificateRouteAliases(hostname)): void {
  const find = db.prepare("SELECT instance_id FROM project_certificates WHERE hostname = ?");
  for (const name of [hostname, ...aliases]) {
    const binding = find.get(name) as { instance_id: number } | undefined;
    if (binding && binding.instance_id !== projectId) throw new Error("Hostname overlaps a managed certificate assigned to another project.");
  }
}
