import type { LocalStatusProject, LocalStatusReport, PeerAlert } from "../api/types";

export type HomeState = LocalStatusProject["state"] | "unknown";
export type HomeIssue = Omit<PeerAlert, "since"> & { since: string | null };
export type HomeProject = LocalStatusProject & { displayState: HomeState; alerts: HomeIssue[] };
const emptyCounts = (): Record<HomeState, number> => ({
  ready: 0, starting: 0, down: 0, problem: 0, paused: 0, "not-deployed": 0, unknown: 0,
});

/** A reason from the server as a sentence of its own. One that opens with a service's name keeps it as it is written. */
export function sentence(reason: string): string {
  const text = /^(the|a|its|all|waiting|checking) /.test(reason) ? reason[0]!.toUpperCase() + reason.slice(1) : reason;
  return `${text}.`;
}

export const projectNeedsAttention = (p: HomeProject) => p.displayState === "down" || p.displayState === "problem" || p.alerts.length > 0;

/** A stale report confirms nothing, but while it is `recent` it still says what the state last was; the page says that it is old. */
export function buildHomeModel(report: LocalStatusReport, stale: boolean, recent = false) {
  const lost = stale && !recent;
  // Docker down means the server's status is a last-known health fallback, not
  // a confirmed container state. Do not turn it into a green count.
  const dockerUnavailable = report.alerts.some(a => a.code === "host_docker_down");
  const uncertain = stale || dockerUnavailable;
  const alerts: HomeIssue[] = [...report.alerts];
  const byProject = new Map<number, HomeIssue[]>();
  for (const a of alerts) {
    if (a.projectId === null) continue;
    const list = byProject.get(a.projectId) ?? [];
    list.push(a);
    byProject.set(a.projectId, list);
  }
  const projects: HomeProject[] = [];
  const counts = emptyCounts();
  for (const p of report.projects) {
    // Paused is an operator choice, even if Docker is unavailable. A report
    // that is too old cannot confirm even that choice.
    const displayState = lost || (dockerUnavailable && p.state !== "paused") ? "unknown" : p.state;
    const projectAlerts = byProject.get(p.id) ?? [];
    // One failed check raises no alert until a second one agrees. Home still
    // explains the project, without inventing a failure time.
    if ((displayState === "problem" || displayState === "down") &&
        !projectAlerts.some(a => a.code === "project_down" || a.code === "project_unhealthy")) {
      const issue: HomeIssue = {
        id: `home_project_state:${p.id}`,
        severity: displayState === "down" ? "critical" : "warning",
        code: "home_project_state", scope: "project", projectId: p.id,
        subject: p.name,
        message: p.reason ? sentence(p.reason) : "Check the project's containers and logs.",
        since: null,
      };
      alerts.push(issue);
      projectAlerts.push(issue);
    }
    projects.push({ ...p, displayState, alerts: projectAlerts });
    counts[displayState]++;
  }
  alerts.sort((a, b) => Number(b.severity === "critical") - Number(a.severity === "critical") ||
    (a.since ?? "").localeCompare(b.since ?? "") || a.id.localeCompare(b.id));
  return { counts, alerts, projects, uncertain, dockerUnavailable };
}

export function sampleIsStale(sampledAt: string | null | undefined, now: number, maxAgeMs = 60_000): boolean {
  if (!sampledAt || !Number.isFinite(now)) return true;
  const ts = Date.parse(sampledAt);
  return !Number.isFinite(ts) || ts > now + 5_000 || now - ts > maxAgeMs;
}

/** Compare source timestamps to server time, not the operator's clock. */
export function homeFreshness(report: LocalStatusReport, receivedAt: number, now: number, failed: boolean) {
  const elapsed = Math.max(0, now - receivedAt);
  const age = report.ageSeconds === null ? null : report.ageSeconds + elapsed / 1000;
  const stale = failed || report.stale !== false || age === null || !Number.isFinite(age) || age < 0 || age > 30;
  const hostStale = stale || sampleIsStale(report.host?.sampledAt, report.observedAt + elapsed);
  return { age, stale, hostStale };
}
