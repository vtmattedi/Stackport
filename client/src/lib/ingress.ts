import type { CertbotEntry } from "../api/types";

const FAILURES: Record<string, string> = {
  "name-does-not-resolve": "The proxy cannot find it",
  "connection-refused": "Nothing listens on this port",
  "timed-out": "It does not answer in time",
  "probe-failed": "It could not be checked",
};

/** Host ports in Docker's own list of a container's ports that any address can reach, such as "0.0.0.0:5432->5432/tcp". */
export function openPorts(ports: string): number[] {
  return [...new Set([...ports.matchAll(/(?:^|[\s,])(?:0\.0\.0\.0|\[::\]|::):(\d+)(?:-\d+)?->/g)].map((match) => Number(match[1])))];
}

/** Why the proxy could not reach a container, in words. */
export function routeFailure(failure: string | null): string {
  return (failure && FAILURES[failure]) || "The proxy cannot reach it";
}

const DAY_MS = 86_400_000;
export const daysLeft = (expiresAt: string, now = Date.now()): number => Math.floor((Date.parse(expiresAt) - now) / DAY_MS);

/** A hostname's certificate in a few words. */
export function certificateNote(useSsl: boolean, entry: Pick<CertbotEntry, "status" | "expiresAt"> | undefined, now = Date.now()): { text: string; tone: "ok" | "warn" | "bad" | "idle" } {
  if (!entry || entry.status === "missing") return useSsl ? { text: "No certificate yet", tone: "bad" } : { text: "HTTP only", tone: "idle" };
  if (entry.status === "expired") return { text: "Certificate expired", tone: "bad" };
  if (!entry.expiresAt) return { text: "HTTPS", tone: entry.status === "unknown" ? "idle" : "ok" };
  const days = daysLeft(entry.expiresAt, now);
  return { text: `HTTPS, ${days} ${days === 1 ? "day" : "days"} left`, tone: entry.status === "expiring" ? "warn" : "ok" };
}
