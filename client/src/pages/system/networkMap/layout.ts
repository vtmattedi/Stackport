import { MarkerType, type Node } from "@xyflow/react";
import type { Topology, TopologyContainer } from "../../../api/types";
import { containerSeverity, type Selection, type Severity } from "./model";
import type { WireEdge } from "./Wire";

/**
 * Where everything on the server map goes. Fixed rows, top to bottom: the internet, what listens for it (nginx and the TCP
 * forwards), the shared ingress network, then one box per project or stack (with a cluster around those that share a network). Everything is sorted, so a refresh that changes
 * nothing moves nothing.
 */

export interface CardData extends Record<string, unknown> {
  selection: Selection;
  title: string;
  lines: string[];
  severity: Severity | null;
  state: "up" | "down" | "idle";
  dimmed: boolean;
}

export type CardNode = Node<CardData, "card" | "box" | "cluster" | "bus">;

const CARD_W = 220;
const CARD_H = 84;
const GAP = 24;
const PAD = 16;
const HEADER = 52;
const ROW_W = 1180;
const ENTRY_Y = 150;
const BUS_Y = 300;
const GROUPS_Y = 390;
/** Lanes where wires turn, between the row that listens and the shared network. */
const LANE = { route: 258, forward: 274, published: 286 };
const MARGIN_X = -32;

const SHARED_NETWORK = "stackport-proxy";
const GROUP_PREFIX = "stackport-group-";
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

function card(id: string, x: number, y: number, data: CardData, parentId?: string): CardNode {
  return { id, type: "card", position: { x, y }, data, width: CARD_W, height: CARD_H, ...(parentId ? { parentId } : {}) };
}

function containerLines(c: TopologyContainer): string[] {
  const ips = c.networks.map((n) => n.ip).filter(Boolean);
  const ports = c.published.length
    ? c.published.map((p) => `${p.public ? "" : "local "}:${p.hostPort}→${p.containerPort}`)
    : c.exposedPorts.map((p) => `:${p.replace("/tcp", "")}`);
  return [
    c.state === "running" ? (ips.join("  ") || (c.hostNetwork ? "host network" : "no address")) : c.state,
    ports.slice(0, 3).join("  ") + (ports.length > 3 ? ` +${ports.length - 3}` : ""),
  ];
}

const containerState = (c: TopologyContainer): CardData["state"] => (c.state !== "running" ? "idle" : c.health === "unhealthy" ? "down" : "up");

export interface LayoutOptions {
  matches: Set<string> | null;
  /** Show only the members of this network at full strength. */
  network: string | null;
  warningsOnly: boolean;
}

export function layoutServer(topology: Topology, options: LayoutOptions): { nodes: CardNode[]; edges: WireEdge[] } {
  const severity = containerSeverity(topology);
  const nodes: CardNode[] = [];
  const edges: WireEdge[] = [];
  /** The tops of each container's card, box and row of boxes, for routing wires to it. */
  const places = new Map<string, { rowTop: number; boxTop: number; cardTop: number }>();
  const labelled = new Map<string, number>();
  const dim = (c: TopologyContainer): boolean =>
    (options.matches !== null && !options.matches.has(c.id))
    || (options.network !== null && !c.networks.some((n) => n.name === options.network))
    || (options.warningsOnly && !severity.has(c.id));

  const nginx = topology.containers.find((c) => c.role === "nginx");
  const listed = new Set(topology.forwards.map((f) => f.proxyContainerId));
  const grouped = new Map<string, TopologyContainer[]>();
  for (const c of topology.containers) {
    if (c === nginx || (c.role === "tcp-proxy" && listed.has(c.id))) continue;
    grouped.set(c.group, [...(grouped.get(c.group) ?? []), c]);
  }

  // Projects with a way in first, then other projects, then Stackport and everything else.
  const reached = new Set([...topology.routes, ...topology.forwards].map((way) => way.containerId));
  const order = ([, members]: [string, TopologyContainer[]]): number =>
    members.some((c) => c.role === "project" && reached.has(c.id)) ? 0 : members.some((c) => c.role === "project") ? 1 : 2;
  const groups = [...grouped].sort((a, b) => order(a) - order(b) || a[0].localeCompare(b[0]));

  // Projects on a network they share with each other (a network group) are a cluster, drawn around their boxes.
  // The ingress network does not count: every routed project joins it.
  const projectNetworks = (members: TopologyContainer[]): string[] => [...new Set(members.filter((c) => c.role === "project")
    .flatMap((c) => c.networks.map((n) => n.name)).filter((n) => n !== SHARED_NETWORK && n !== "bridge"))];
  interface Block { boxes: [string, TopologyContainer[]][]; networks: Set<string>; shared: Set<string> }
  let blocks: Block[] = [];
  for (const entry of groups) {
    const networks = new Set(projectNetworks(entry[1]));
    const linked = blocks.filter((block) => [...networks].some((n) => block.networks.has(n)));
    if (!linked.length) { blocks.push({ boxes: [entry], networks, shared: new Set() }); continue; }
    const [first, ...rest] = linked as [Block, ...Block[]];
    for (const other of [...rest, { boxes: [entry], networks, shared: new Set<string>() }]) {
      for (const n of other.networks) if (first.networks.has(n)) first.shared.add(n);
      for (const n of other.shared) first.shared.add(n);
      for (const n of other.networks) first.networks.add(n);
      first.boxes.push(...other.boxes);
    }
    blocks = blocks.filter((block) => !rest.includes(block));
  }

  const describe = (name: string): string | null => {
    const net = topology.networks.find((n) => n.name === name);
    return net ? `${net.name.startsWith("stackport-iso-") ? "isolated " : ""}${net.subnets[0] ?? ""}` : null;
  };
  const columnsOf = (members: TopologyContainer[]): number => (members.length > 4 ? 3 : Math.min(2, members.length));
  const boxSize = (members: TopologyContainer[]) => ({
    w: columnsOf(members) * CARD_W + (columnsOf(members) - 1) * GAP + PAD * 2,
    h: HEADER + Math.ceil(members.length / columnsOf(members)) * (CARD_H + GAP) - GAP + PAD,
  });

  let x = 0;
  let y = GROUPS_Y;
  let rowHeight = 0;
  let width = 0;
  for (const block of blocks) {
    const clustered = block.boxes.length > 1;
    // Where each project box sits inside the block: at its corner, or side by side under the cluster's heading.
    let innerX = clustered ? PAD : 0;
    let innerY = clustered ? HEADER : 0;
    let innerRow = 0;
    let w = 0;
    let h = 0;
    const boxes = block.boxes.map(([name, members]) => {
      const size = boxSize(members);
      if (clustered && innerX > PAD && innerX + size.w > ROW_W - PAD) { innerX = PAD; innerY += innerRow + GAP; innerRow = 0; }
      const box = { name, members, x: innerX, y: innerY, ...size };
      innerX += size.w + GAP;
      innerRow = Math.max(innerRow, size.h);
      w = Math.max(w, box.x + size.w + (clustered ? PAD : 0));
      h = Math.max(h, box.y + size.h + (clustered ? PAD : 0));
      return box;
    });
    if (x > 0 && x + w > ROW_W) { x = 0; y += rowHeight + GAP * 2; rowHeight = 0; }

    const clusterId = `cl-${boxes[0]!.name}`;
    if (clustered) {
      const shared = [...block.shared].sort();
      const group = shared.find((n) => n.startsWith(GROUP_PREFIX));
      nodes.push({
        id: clusterId, type: "cluster", position: { x, y }, width: w, height: h,
        data: {
          selection: { type: "network", name: shared[0]! }, title: group ? `Cluster · ${group.slice(GROUP_PREFIX.length)}` : "Cluster",
          lines: [shared.map((n) => `${n} ${describe(n) ?? ""}`.trim()).join(" · ")], severity: null, state: "up",
          dimmed: boxes.every((box) => box.members.every(dim)),
        },
      });
    }
    for (const box of boxes) {
      const id = `g-${box.name}`;
      const own = [...new Set(box.members.flatMap((c) => c.networks.map((n) => n.name)))].filter((n) => n !== SHARED_NETWORK && !block.shared.has(n));
      const boxTop = y + box.y;
      nodes.push({
        id, type: "box", position: clustered ? { x: box.x, y: box.y } : { x, y }, width: box.w, height: box.h, ...(clustered ? { parentId: clusterId } : {}),
        data: { selection: { type: "group", key: box.name }, title: box.name, lines: [own.map(describe).filter(Boolean).join(" · ")], severity: null, state: "up", dimmed: box.members.every(dim) },
      });
      box.members.forEach((c, i) => {
        const column = i % columnsOf(box.members);
        const cardY = HEADER + Math.floor(i / columnsOf(box.members)) * (CARD_H + GAP);
        places.set(`c-${c.id}`, { rowTop: y, boxTop, cardTop: boxTop + cardY });
        nodes.push(card(`c-${c.id}`, PAD + column * (CARD_W + GAP), cardY, {
          selection: { type: "container", id: c.id }, title: c.service ?? c.name, lines: containerLines(c),
          severity: severity.get(c.id) ?? null, state: containerState(c), dimmed: dim(c),
        }, id));
      });
    }
    x += w + GAP * 2;
    rowHeight = Math.max(rowHeight, h);
    width = Math.max(width, x - GAP * 2);
  }

  const routed = topology.routes.filter((r) => r.containerId);
  const entries: { id: string; data: CardData }[] = [];
  if (nginx || topology.routes.length) {
    const failing = topology.warnings.filter((w) => w.target.type === "route");
    entries.push({
      id: "nginx",
      data: {
        selection: nginx ? { type: "container", id: nginx.id } : { type: "internet" },
        title: "nginx",
        lines: [plural(topology.routes.length, "hostname"), nginx?.state === "running" ? nginx.published.map((p) => `:${p.hostPort}`).join("  ") : "not running"],
        severity: failing.some((w) => w.severity === "error") || nginx?.state !== "running" ? "error" : failing.length ? "warning" : null,
        state: nginx?.state === "running" ? "up" : "down",
        dimmed: false,
      },
    });
  }
  for (const f of topology.forwards) {
    const target = topology.containers.find((c) => c.id === f.containerId);
    entries.push({
      id: `forward-${f.id}`,
      data: {
        selection: { type: "forward", id: f.id },
        title: `TCP :${f.publicPort}`,
        lines: [`→ ${target?.group ?? "?"} / ${f.service}:${f.containerPort}`, f.listening ? "public" : "listener unavailable"],
        severity: f.listening && !f.lastError ? "warning" : "error",
        state: f.listening ? "up" : "down",
        dimmed: options.matches !== null && !(f.containerId && options.matches.has(f.containerId)),
      },
    });
  }

  width = Math.max(width, entries.length * (CARD_W + GAP) - GAP, CARD_W * 3);
  const entryStart = (width - (entries.length * (CARD_W + GAP) - GAP)) / 2;
  entries.forEach((entry, i) => nodes.push(card(entry.id, entryStart + i * (CARD_W + GAP), ENTRY_Y, entry.data)));
  nodes.push(card("internet", (width - CARD_W) / 2, 0, {
    selection: { type: "internet" }, title: "Internet", lines: ["Ways into this server", plural(topology.warnings.filter((w) => w.severity !== "info").length, "warning")],
    severity: null, state: "up", dimmed: false,
  }));

  const shared = topology.networks.find((n) => n.name === SHARED_NETWORK);
  if (shared) {
    nodes.push({
      id: "bus", type: "bus", position: { x: 0, y: BUS_Y }, width, height: 34,
      data: { selection: { type: "network", name: shared.name }, title: shared.name, lines: [shared.subnets.join(", ")], severity: null, state: "up", dimmed: options.network !== null && options.network !== shared.name },
    });
  }

  const route = (target: string, lane: number): WireEdge["data"] => {
    const place = places.get(target);
    // The entry row: straight across the band under the internet.
    if (!place) return { lane: ENTRY_Y - 40, detour: null, labelY: ENTRY_Y - 18 };
    const topRow = place.cardTop === place.boxTop + HEADER;
    // Nothing is above a box in the first row, or above the first boxes inside a cluster there.
    const direct = place.rowTop === GROUPS_Y && place.boxTop <= GROUPS_Y + HEADER;
    // A second wire into the same card gets its label one line up, so both can be read.
    const nth = labelled.get(target) ?? 0;
    labelled.set(target, nth + 1);
    return {
      lane,
      detour: direct ? null : { x: MARGIN_X, y: place.boxTop - 14 },
      // Above the box; for a cluster's first boxes that is above the cluster, clear of its heading.
      labelY: (topRow ? (place.boxTop === place.rowTop + HEADER ? place.rowTop : place.boxTop) - 14 : place.cardTop - 12) - nth * 17,
    };
  };

  const edge = (id: string, source: string, target: string, kind: "https" | "http" | "tcp" | "published" | "down", label: string): void => {
    const color = { https: "var(--map-https)", http: "var(--map-warn)", tcp: "var(--map-warn)", published: "var(--map-warn)", down: "var(--map-down)" }[kind];
    const lane = kind === "published" ? LANE.published : source === "nginx" ? LANE.route : LANE.forward;
    edges.push({
      id, source, target, label: label.length > 34 ? `${label.slice(0, 33)}…` : label, type: "wire", data: route(target, lane),
      style: { stroke: color, strokeWidth: 2, ...(kind === "https" ? {} : { strokeDasharray: "6 4" }) },
      markerEnd: { type: MarkerType.ArrowClosed, color },
    });
  };

  if (nginx?.published.length) edge("e-web", "internet", "nginx", "https", nginx.published.map((p) => p.hostPort).join(" / "));
  const perContainer = new Map<string, typeof routed>();
  for (const route of routed) perContainer.set(route.containerId!, [...(perContainer.get(route.containerId!) ?? []), route]);
  for (const [containerId, routes] of perContainer) {
    const broken = topology.warnings.some((w) => w.severity === "error" && w.target.type === "route" && routes.some((r) => r.id === w.target.id));
    const plain = routes.some((r) => !r.useSsl);
    const first = routes[0]!;
    edge(`e-route-${containerId}`, "nginx", `c-${containerId}`, broken ? "down" : plain ? "http" : "https",
      `${first.hostname}${routes.length > 1 ? ` +${routes.length - 1}` : ""}`);
  }
  for (const f of topology.forwards) {
    edge(`e-in-${f.id}`, "internet", `forward-${f.id}`, f.listening ? "tcp" : "down", `⚠ :${f.publicPort}`);
    if (f.containerId) edge(`e-fwd-${f.id}`, `forward-${f.id}`, `c-${f.containerId}`, f.listening ? "tcp" : "down", `:${f.containerPort}`);
  }
  for (const c of topology.containers) {
    const open = c.published.filter((p) => p.public);
    if (c === nginx || c.role === "tcp-proxy" || !open.length) continue;
    edge(`e-pub-${c.id}`, "internet", `c-${c.id}`, "published", `⚠ ${open.map((p) => `:${p.hostPort}`).join(" ")}`);
  }

  return { nodes, edges };
}
