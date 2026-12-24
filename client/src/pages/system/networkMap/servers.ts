import type { Edge } from "@xyflow/react";
import type { PeersOverview, StatusSummary } from "../../../api/types";
import { PEER_STATE } from "../../../lib/peerState";
import type { CardNode } from "./layout";

const W = 220;
const GAP = 40;

const counts = (summary: StatusSummary | null): string[] =>
  summary
    ? [`${summary.projects.ready}/${summary.projects.total} projects ready`, summary.alerts.total ? `${summary.alerts.total} ${summary.alerts.total === 1 ? "alert" : "alerts"}` : "No alerts"]
    : ["No report yet"];

const severity = (summary: StatusSummary | null) => (summary?.alerts.critical ? "error" as const : summary?.alerts.total ? "warning" as const : null);

/** This server with its paired peers below it. `self` is the server card's id: zooming into it opens the server map. */
export function layoutServers(name: string, local: StatusSummary | null, peers: PeersOverview["controlling"]): { nodes: CardNode[]; edges: Edge[] } {
  const width = Math.max(1, peers.length) * (W + GAP) - GAP;
  const nodes: CardNode[] = [{
    id: "self", type: "card", position: { x: (width - W) / 2, y: 0 }, width: W, height: 84,
    data: { selection: { type: "internet" }, title: name, lines: ["This server · open map", counts(local)[0]!], severity: severity(local), state: "up", dimmed: false },
  }];
  const edges: Edge[] = [];
  peers.forEach((peer, i) => {
    const online = peer.status.state === "online";
    nodes.push({
      id: `peer-${peer.id}`, type: "card", position: { x: i * (W + GAP), y: 190 }, width: W, height: 84,
      data: {
        selection: { type: "peer", id: peer.id }, title: peer.name,
        lines: [(PEER_STATE[peer.status.state] ?? PEER_STATE.unknown).label, counts(peer.summary)[0]!],
        severity: online ? severity(peer.summary) : "warning", state: online ? "up" : "down", dimmed: false,
      },
    });
    edges.push({ id: `e-peer-${peer.id}`, source: "self", target: `peer-${peer.id}`, label: "paired", style: { stroke: online ? "var(--map-https)" : "var(--map-down)", strokeWidth: 2 } });
  });
  return { nodes, edges };
}
