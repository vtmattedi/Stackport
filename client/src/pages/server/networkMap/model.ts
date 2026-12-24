import type { Topology, TopologyContainer, TopologyRoute, TopologyWarning } from "../../../api/types";

/** What the details panel is showing. */
export type Selection =
  | { type: "internet" }
  | { type: "container"; id: string }
  | { type: "way"; key: string }
  | { type: "project"; key: string }
  | { type: "network"; name: string };

export type Tone = "ok" | "warning" | "error";

/** One way in from outside: a hostname through nginx, or a port that skips it. */
export interface Way {
  key: string;
  kind: "hostname" | "forward" | "published" | "host";
  title: string;
  /** Where it leads, such as `web:3000`. */
  target: string;
  tone: Tone;
  /** The container it reaches, or null when there is none. */
  containerId: string | null;
}

export interface MapProject {
  key: string;
  name: string;
  /** The Stackport instance, or null for Stackport itself and anything it does not manage. */
  instanceId: number | null;
  containers: TopologyContainer[];
  ways: Way[];
  /** Networks only this project is on. */
  networks: string[];
}

/** Projects that can reach each other over a network they share, or one project on its own. */
export interface MapBlock { key: string; shared: string[]; projects: MapProject[] }

export interface NetworkMapModel { nginx: TopologyContainer | null; blocks: MapBlock[] }

/** nginx reaches every routed project over this one, so being on it does not tie two projects together. */
export const INGRESS_NETWORK = "stackport-proxy";
const GROUP_PREFIX = "stackport-group-";

export const networkTitle = (name: string): string => name.startsWith(GROUP_PREFIX) ? name.slice(GROUP_PREFIX.length) : name;
export const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;
export const serviceName = (container: TopologyContainer): string => container.service ?? container.name;
export const isRunning = (container: TopologyContainer): boolean => container.state === "running";

const wayKey = (type: TopologyWarning["target"]["type"], id: string): string => `${type}:${id}`;
export const routeKey = (route: TopologyRoute): string => wayKey("route", route.id);
export const forwardKey = (id: number): string => wayKey("forward", String(id));

export const warningsFor = (topology: Topology, type: TopologyWarning["target"]["type"], id: string): TopologyWarning[] =>
  topology.warnings.filter((warning) => warning.target.type === type && warning.target.id === id);

/** Worth acting on. The rest is background. */
export const needsLook = (topology: Topology): TopologyWarning[] => topology.warnings.filter(({ severity }) => severity !== "info");

/** One entry per hostname, port or container with something to look at, worst first, however many things are wrong with it. */
export function lookList(topology: Topology): { warning: TopologyWarning; more: number }[] {
  const found = new Map<string, { warning: TopologyWarning; more: number }>();
  for (const warning of needsLook(topology)) {
    const key = wayKey(warning.target.type, warning.target.id);
    const entry = found.get(key);
    if (entry) entry.more++;
    else found.set(key, { warning, more: 0 });
  }
  return [...found.values()];
}

/** What a warning is about, so it can be opened from the summary. */
export function warningSelection({ target }: TopologyWarning): Selection {
  return target.type === "container" ? { type: "container", id: target.id } : { type: "way", key: wayKey(target.type, target.id) };
}

function toneOf(warnings: TopologyWarning[]): Tone {
  return warnings.some(({ severity }) => severity === "error") ? "error" : warnings.some(({ severity }) => severity === "warning") ? "warning" : "ok";
}

function waysOf(topology: Topology, hidden: Set<string>): (Way & { owner: string; group: string; instanceId: number | null })[] {
  const own = (projectId: number | null, group: string) => ({ owner: ownerKey(projectId, group), group, instanceId: projectId });
  return [
    ...topology.routes.map((route) => ({
      key: routeKey(route), kind: "hostname" as const, title: route.hostname, containerId: route.containerId,
      target: route.service && route.containerPort ? `${route.service}:${route.containerPort}` : "no service chosen",
      tone: toneOf(warningsFor(topology, "route", route.id)), ...own(route.projectId, route.group),
    })),
    ...topology.forwards.map((forward) => ({
      key: forwardKey(forward.id), kind: "forward" as const, title: `TCP port ${forward.publicPort}`, containerId: forward.containerId,
      target: `${forward.service}:${forward.containerPort}`,
      tone: toneOf(warningsFor(topology, "forward", String(forward.id))), ...own(forward.projectId, forward.group),
    })),
    ...topology.containers.filter((container) => !hidden.has(container.id) && isRunning(container)).flatMap((container) => {
      const open = container.published.filter((port) => port.public);
      const shared = { containerId: container.id, tone: "warning" as const, ...own(container.projectId, container.group) };
      return [
        ...open.map((port) => ({ key: `published:${container.id}:${port.hostPort}/${port.protocol}`, kind: "published" as const, title: `${port.protocol.toUpperCase()} port ${port.hostPort}`, target: `${serviceName(container)}:${port.containerPort}`, ...shared })),
        ...(container.hostNetwork ? [{ key: `host:${container.id}`, kind: "host" as const, title: "Any port it opens", target: `${serviceName(container)} on the host's network`, ...shared }] : []),
      ];
    }),
  ];
}

const ownerKey = (projectId: number | null, group: string): string => projectId === null ? `other:${group}` : `instance:${projectId}`;

/** The whole map in the order it is drawn. Everything is sorted, so a refresh that changes nothing moves nothing. */
export function buildMap(topology: Topology): NetworkMapModel {
  const nginx = topology.containers.find(({ role }) => role === "nginx") ?? null;
  // A forward's own container is drawn as the port it opens.
  const listeners = new Set(topology.forwards.map(({ proxyContainerId }) => proxyContainerId));
  const hidden = new Set(topology.containers.filter((container) => container === nginx || (container.role === "tcp-proxy" && listeners.has(container.id))).map(({ id }) => id));

  const projects = new Map<string, MapProject>();
  const project = (key: string, name: string, instanceId: number | null): MapProject => {
    const found = projects.get(key) ?? { key, name, instanceId, containers: [], ways: [], networks: [] };
    projects.set(key, found);
    return found;
  };
  for (const container of topology.containers) {
    if (!hidden.has(container.id)) project(ownerKey(container.projectId, container.group), container.group, container.projectId).containers.push(container);
  }
  for (const { owner, group, instanceId, ...way } of waysOf(topology, hidden)) project(owner, group, instanceId).ways.push(way);

  for (const item of projects.values()) {
    // Containers follow the order of the ways that reach them, so the wires do not cross.
    const reached = item.ways.map(({ containerId }) => containerId);
    const place = (id: string): number => { const at = reached.indexOf(id); return at < 0 ? reached.length : at; };
    item.containers.sort((a, b) => place(a.id) - place(b.id) || serviceName(a).localeCompare(serviceName(b)));
    item.ways.sort((a, b) => item.containers.findIndex(({ id }) => id === a.containerId) - item.containers.findIndex(({ id }) => id === b.containerId));
    item.networks = [...new Set(item.containers.flatMap(({ networks }) => networks.map(({ name }) => name)))].filter((name) => name !== INGRESS_NETWORK).sort();
  }

  let blocks: MapBlock[] = [];
  const joined = new Map<MapBlock, Set<string>>();
  for (const item of projects.values()) {
    // Docker's default bridge gives containers no names for each other; it is not a network people share on purpose.
    const names = new Set(item.instanceId === null ? [] : item.networks.filter((name) => name !== "bridge"));
    const linked = blocks.filter((block) => [...names].some((name) => joined.get(block)!.has(name)));
    const merged: MapBlock = { key: item.key, projects: [...linked.flatMap((block) => block.projects), item], shared: [...new Set([...linked.flatMap(({ shared }) => shared), ...[...names].filter((name) => linked.some((block) => joined.get(block)!.has(name)))])].sort() };
    joined.set(merged, new Set([...names, ...linked.flatMap((block) => [...joined.get(block)!])]));
    blocks = [...blocks.filter((block) => !linked.includes(block)), merged];
  }

  const byName = (a: MapProject, b: MapProject): number => Number(a.instanceId === null) - Number(b.instanceId === null) || a.name.localeCompare(b.name);
  for (const block of blocks) {
    block.projects.sort((a, b) => Number(!a.ways.length) - Number(!b.ways.length) || byName(a, b));
    block.key = block.projects[0]!.key;
    for (const item of block.projects) item.networks = item.networks.filter((name) => !block.shared.includes(name));
  }
  blocks.sort((a, b) => Number(!a.projects[0]!.ways.length) - Number(!b.projects[0]!.ways.length) || byName(a.projects[0]!, b.projects[0]!));
  return { nginx, blocks };
}

export interface MapFilter { query: string; show: "all" | "look" | "ports" }

const looksWrong = (topology: Topology, item: MapProject): boolean =>
  item.ways.some(({ tone }) => tone !== "ok") || item.containers.some(({ id }) => needsLook(topology).some(({ target }) => target.type === "container" && target.id === id));

/** The blocks left after a filter. A match on any part of a project keeps the whole project, so its wires still make sense. */
export function filterBlocks(topology: Topology, blocks: MapBlock[], { query, show }: MapFilter): MapBlock[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const keep = (item: MapProject, shared: string[]): boolean => {
    if (show === "look" && !looksWrong(topology, item)) return false;
    if (show === "ports" && !item.ways.some(({ kind }) => kind !== "hostname")) return false;
    const text = [
      item.name, ...shared, ...item.networks, ...item.ways.flatMap(({ title, target }) => [title, target]),
      ...item.containers.flatMap((c) => [c.name, c.image, ...c.networks.map(({ ip }) => ip ?? ""), ...c.exposedPorts, ...c.published.map(({ hostPort }) => String(hostPort))]),
    ].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  };
  return blocks.map((block) => ({ ...block, projects: block.projects.filter((item) => keep(item, block.shared)) })).filter(({ projects }) => projects.length > 0);
}

/** The ways in that light up when something on the map is pointed at. */
export function litWays(blocks: MapBlock[], nginxId: string | null, at: Selection | null): Set<string> {
  const lit = new Set<string>();
  if (!at) return lit;
  for (const item of blocks.flatMap(({ projects }) => projects)) {
    for (const way of item.ways) {
      const container = item.containers.find(({ id }) => id === way.containerId);
      if (at.type === "internet" || (at.type === "way" && at.key === way.key) || (at.type === "project" && at.key === item.key)
        || (at.type === "container" && (at.id === way.containerId || (at.id === nginxId && way.kind === "hostname")))
        || (at.type === "network" && container?.networks.some(({ name }) => name === at.name) && (at.name !== INGRESS_NETWORK || way.kind === "hostname"))) lit.add(way.key);
    }
  }
  return lit;
}
