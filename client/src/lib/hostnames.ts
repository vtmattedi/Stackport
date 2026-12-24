import type { CertbotEntry, HostnameOverview } from "../api/types";

/** Every hostname this server answers for, once: a project's, the console's, or one only a certificate remembers. */
export interface HostnameRow {
  domain: string;
  host: HostnameOverview | null;
  isConsole: boolean;
  entry: CertbotEntry | undefined;
  state: HostnameState;
}

/** "attention" is what a person should do something about. */
export type HostnameState = "attention" | "missing" | "ok" | "http";
export const HOSTNAME_FILTERS = ["all", "attention", "missing", "ok"] as const;
export type HostnameFilter = (typeof HOSTNAME_FILTERS)[number];

const ORDER: Record<HostnameState, number> = { attention: 0, missing: 1, ok: 2, http: 2 };

function stateOf(entry: CertbotEntry | undefined, host: HostnameOverview | null): HostnameState {
  const routed = !host || (!!host.service && !!host.containerPort);
  if (entry?.hasCertificate && (entry.status === "expired" || entry.status === "expiring")) return "attention";
  if (!routed) return "attention";
  if (entry?.hasCertificate) return "ok";
  return host && !host.useSsl ? "http" : "missing";
}

export function hostnameRows(hostnames: readonly HostnameOverview[], entries: readonly CertbotEntry[], consoleDomain: string): HostnameRow[] {
  const byDomain = new Map(entries.map((entry) => [entry.domain, entry]));
  const hosts = new Map(hostnames.map((host) => [host.domain, host]));
  const domains = new Set([...hosts.keys(), ...byDomain.keys(), ...(consoleDomain ? [consoleDomain] : [])]);
  return [...domains].map((domain) => {
    const host = hosts.get(domain) ?? null;
    const entry = byDomain.get(domain);
    return { domain, host, entry, isConsole: !host && domain === consoleDomain, state: stateOf(entry, host) };
  }).sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.domain.localeCompare(b.domain));
}

export function matchesHostname(row: HostnameRow, filter: HostnameFilter, text: string): boolean {
  if (filter === "ok" ? row.state !== "ok" && row.state !== "http" : filter !== "all" && row.state !== filter) return false;
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = [row.domain, row.host?.alsoAnswers, row.host?.projectName, row.host?.instanceName, row.host?.service, row.isConsole ? "stackport console" : ""].filter(Boolean).join(" ").toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** Certificates to renew, and hostnames that could get their first one. */
export function certificateWork(rows: readonly HostnameRow[]): { renew: string[]; issue: string[] } {
  return {
    renew: rows.filter(({ entry }) => entry?.hasCertificate && (entry.status === "expired" || entry.status === "expiring")).map(({ domain }) => domain),
    issue: rows.filter(({ entry, state }) => state === "missing" && entry && !entry.hasCertificate).map(({ domain }) => domain),
  };
}
