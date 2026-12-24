import type { Topology, TopologyContainer, TopologyWarning } from "../../../api/types";

/** What the side panel is showing. */
export type Selection =
  | { type: "internet" }
  | { type: "container"; id: string }
  | { type: "forward"; id: number }
  | { type: "group"; key: string }
  | { type: "network"; name: string }
  | { type: "peer"; id: number };

export type Severity = TopologyWarning["severity"];

/** The worst severity per container: its own warnings and those of every way in that leads to it. */
export function containerSeverity(topology: Topology): Map<string, Severity> {
  const rank = { info: 0, warning: 1, error: 2 };
  const found = new Map<string, Severity>();
  const mark = (id: string | null, severity: Severity) => {
    if (id && rank[severity] >= rank[found.get(id) ?? "info"]) found.set(id, severity);
  };
  for (const warning of topology.warnings) {
    const { type, id } = warning.target;
    if (type === "container") mark(id, warning.severity);
    else if (type === "route") mark(topology.routes.find((r) => r.id === id)?.containerId ?? null, warning.severity);
    else mark(topology.forwards.find((f) => String(f.id) === id)?.containerId ?? null, warning.severity);
  }
  return found;
}

export const warningsFor = (topology: Topology, type: TopologyWarning["target"]["type"], id: string) =>
  topology.warnings.filter((w) => w.target.type === type && w.target.id === id);

export const primaryIp = (container: TopologyContainer): string | null =>
  container.networks.find((n) => n.ip)?.ip ?? null;

/** Ids of the containers a search matches, by name, service, group, address, port or hostname. Null when nothing is being searched. */
export function searchMatches(topology: Topology, query: string): Set<string> | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const matches = new Set<string>();
  for (const c of topology.containers) {
    const words = [
      c.name, c.service ?? "", c.group, c.image,
      ...c.networks.flatMap((n) => [n.name, n.ip ?? ""]),
      ...c.exposedPorts,
      ...c.published.map((p) => String(p.hostPort)),
      ...topology.routes.filter((r) => r.containerId === c.id).map((r) => r.hostname),
      ...topology.forwards.filter((f) => f.containerId === c.id).map((f) => String(f.publicPort)),
    ];
    if (words.some((word) => word.toLowerCase().includes(q))) matches.add(c.id);
  }
  return matches;
}
