import type { LocalStatusProject, LocalStatusReport, PeerAlert } from "../api/types";
import { deriveOrganization, statusOrganization, type OrganizationSection } from "./projectOrganization";

export type HomeState = LocalStatusProject["state"] | "unknown";
export type HomeIssue = Omit<PeerAlert, "since"> & { since: string | null };
export type HomeProject = LocalStatusProject & { displayState: HomeState; alerts: HomeIssue[] };
export interface HomeGroup {
  key: string;
  label: string;
  name: string | null;
  projects: HomeProject[];
  counts: Record<HomeState, number>;
  alerts: number;
}

const emptyCounts = (): Record<HomeState, number> => ({
  ready: 0, down: 0, problem: 0, paused: 0, "not-deployed": 0, unknown: 0,
});

const criticalCount = (alerts: HomeIssue[]) => alerts.filter(a => a.severity === "critical").length;
export const projectNeedsAttention = (p: HomeProject) => p.displayState === "down" || p.displayState === "problem" || p.alerts.length > 0;
const stateRank = (p: HomeProject) => p.displayState === "down" || criticalCount(p.alerts) > 0 ? 0
  : projectNeedsAttention(p) ? 1 : p.displayState === "unknown" ? 2 : p.displayState === "ready" ? 3 : 4;

export function summarizeHomeGroups(sections: OrganizationSection<HomeProject>[]): HomeGroup[] {
  return sections.map((section) => {
    const counts = emptyCounts();
    const projects = section.items.map(({ project }) => project).sort((a, b) => stateRank(a) - stateRank(b) || a.name.localeCompare(b.name) || a.id - b.id);
    for (const project of projects) counts[project.displayState]++;
    return { key: section.key, label: section.label, name: section.value, projects, counts, alerts: projects.reduce((sum, project) => sum + project.alerts.length, 0) };
  }).sort((a, b) => {
    const aProblems = a.projects.filter(projectNeedsAttention).length;
    const bProblems = b.projects.filter(projectNeedsAttention).length;
    const aCritical = a.projects.filter(p => stateRank(p) === 0).length;
    const bCritical = b.projects.filter(p => stateRank(p) === 0).length;
    return bCritical - aCritical || bProblems - aProblems || Number(a.name === null) - Number(b.name === null) ||
      a.label.localeCompare(b.label);
  });
}

export function buildHomeModel(report: LocalStatusReport, stale: boolean) {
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
    // Paused is an operator choice, even if Docker is unavailable. A stale
    // snapshot cannot confirm even that choice.
    const displayState = stale || (dockerUnavailable && p.state !== "paused") ? "unknown" : p.state;
    const projectAlerts = byProject.get(p.id) ?? [];
    // Pending health checks are not failures in the shared alert engine.
    // Explain a non-ready project on Home without inventing a failure time.
    if ((displayState === "problem" || displayState === "down") &&
        !projectAlerts.some(a => a.code === "project_down" || a.code === "project_unhealthy")) {
      const issue: HomeIssue = {
        id: `home_project_state:${p.id}`,
        severity: displayState === "down" ? "critical" : "warning",
        code: "home_project_state", scope: "project", projectId: p.id,
        subject: p.name,
        message: p.health === "unknown" && displayState === "problem"
          ? "Awaiting a successful health check; readiness has not been confirmed."
          : "Project state requires attention; check the project details.",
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
  const { sections } = deriveOrganization(projects.map(statusOrganization), { groupBy: "group" });
  return { counts, alerts, projects, groups: summarizeHomeGroups(sections), uncertain, dockerUnavailable };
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
