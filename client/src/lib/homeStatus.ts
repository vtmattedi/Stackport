import type { LocalStatusProject, LocalStatusReport, PeerAlert } from "../api/types";

export type HomeState = LocalStatusProject["state"] | "unknown";
export type HomeProject = LocalStatusProject & { displayState: HomeState; alerts: PeerAlert[] };
export interface HomeGroup {
  name: string | null;
  projects: HomeProject[];
  counts: Record<HomeState, number>;
  alerts: number;
}

const emptyCounts = (): Record<HomeState, number> => ({
  ready: 0, down: 0, problem: 0, paused: 0, "not-deployed": 0, unknown: 0,
});

const criticalCount = (alerts: PeerAlert[]) => alerts.filter(a => a.severity === "critical").length;
export const projectNeedsAttention = (p: HomeProject) => p.displayState === "down" || p.displayState === "problem" || p.alerts.length > 0;
const stateRank = (p: HomeProject) => p.displayState === "down" || criticalCount(p.alerts) > 0 ? 0
  : projectNeedsAttention(p) ? 1 : p.displayState === "unknown" ? 2 : p.displayState === "ready" ? 3 : 4;

export function buildHomeModel(report: LocalStatusReport, stale: boolean) {
  // Docker down means the server's status is a last-known health fallback, not
  // a confirmed container state. Do not turn it into a green count.
  const uncertain = stale || report.alerts.some(a => a.code === "host_docker_down");
  const alerts = [...report.alerts].sort((a, b) =>
    Number(b.severity === "critical") - Number(a.severity === "critical") ||
    a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
  const byProject = new Map<number, PeerAlert[]>();
  for (const a of alerts) {
    if (a.projectId === null) continue;
    const list = byProject.get(a.projectId) ?? [];
    list.push(a);
    byProject.set(a.projectId, list);
  }
  const groups = new Map<string | null, HomeGroup>();
  const counts = emptyCounts();
  for (const p of report.projects) {
    const displayState = uncertain ? "unknown" : p.state;
    const project: HomeProject = { ...p, displayState, alerts: byProject.get(p.id) ?? [] };
    const group = groups.get(p.group) ?? { name: p.group, projects: [], counts: emptyCounts(), alerts: 0 };
    group.projects.push(project);
    group.counts[displayState]++;
    group.alerts += project.alerts.length;
    counts[displayState]++;
    groups.set(p.group, group);
  }
  const sortedGroups = [...groups.values()].map(g => ({
    ...g,
    projects: g.projects.sort((a, b) => stateRank(a) - stateRank(b) || a.name.localeCompare(b.name) || a.id - b.id),
  })).sort((a, b) => {
    const aProblems = a.projects.filter(projectNeedsAttention).length;
    const bProblems = b.projects.filter(projectNeedsAttention).length;
    return bProblems - aProblems || Number(a.name === null) - Number(b.name === null) ||
      (a.name ?? "").localeCompare(b.name ?? "");
  });
  return { counts, alerts, groups: sortedGroups, uncertain };
}

export function sampleIsStale(sampledAt: string | null | undefined, now: number, maxAgeMs = 60_000): boolean {
  if (!sampledAt) return true;
  const ts = Date.parse(sampledAt);
  return !Number.isFinite(ts) || ts > now + 5_000 || now - ts > maxAgeMs;
}
