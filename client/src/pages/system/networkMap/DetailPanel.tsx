import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { X } from "lucide-react";
import { api } from "../../../api/client";
import type { PeersOverview, Topology, TopologyForward, TopologyRoute, TopologyWarning } from "../../../api/types";
import { Button } from "../../../components/ui/button";
import { Hint } from "../../../components/ui/text";
import { TimeAgo } from "../../../components/TimeAgo";
import { formatShortDateTime } from "../../../lib/format";
import { PEER_STATE } from "../../../lib/peerState";
import { warningsFor, type Selection } from "./model";
import styles from "./NetworkMap.module.scss";

interface Props {
  topology: Topology;
  peers: PeersOverview["controlling"];
  selection: Selection;
  onSelect: (selection: Selection) => void;
  onClose: () => void;
}

function Warnings({ list }: { list: TopologyWarning[] }) {
  if (!list.length) return null;
  return (
    <ul className={styles.warnings}>
      {list.map((w) => <li key={w.id} className={w.severity === "error" ? styles.iconError : w.severity === "warning" ? styles.iconWarning : undefined}>{w.message}</li>)}
    </ul>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className={styles.fact}><dt>{label}</dt><dd>{children}</dd></div>;
}

/** Whether nginx can reach the route right now: asked when the panel opens, because each check runs inside nginx. */
function Reachability({ route }: { route: TopologyRoute }) {
  const { data, error } = useQuery({
    queryKey: ["system", "topology", "health", route.projectId],
    queryFn: () => api.getProjectIngressHealth(route.projectId!),
    enabled: route.projectId !== null && !!route.service,
    retry: false,
  });
  if (route.projectId === null || !route.service) return null;
  const found = data?.routes.find((r) => r.domain === route.hostname);
  return <Fact label="Reachable from nginx">{error ? "Could not check" : !data ? "Checking…" : !found ? "Not checked" : found.reachable ? "Yes" : `No: ${found.detail}`}</Fact>;
}

function RouteBlock({ topology, route }: { topology: Topology; route: TopologyRoute }) {
  const cert = route.certificate;
  return (
    <div className={styles.block}>
      <a href={`${route.useSsl ? "https" : "http"}://${route.hostname}`} target="_blank" rel="noreferrer" className="wrap-anywhere">{route.useSsl ? "https" : "http"}://{route.hostname}</a>
      <dl>
        <Fact label="Goes to">{route.service ? `${route.service}:${route.containerPort}` : "No service chosen"}</Fact>
        <Fact label="Certificate">{!cert ? "Unknown" : `${cert.status}${cert.expiresAt ? ` · ${formatShortDateTime(cert.expiresAt, "")}` : ""}`}</Fact>
        <Fact label="DNS points to">{route.addresses.join(", ") || "Did not resolve"}</Fact>
        <Reachability route={route} />
      </dl>
      <Warnings list={warningsFor(topology, "route", route.id)} />
    </div>
  );
}

function ForwardBlock({ topology, forward }: { topology: Topology; forward: TopologyForward }) {
  const { data, error } = useQuery({
    queryKey: ["system", "topology", "tcp", forward.projectId],
    queryFn: () => api.listTcpExposures(forward.projectId),
    retry: false,
  });
  const live = data?.find((e) => e.id === forward.id);
  return (
    <div className={styles.block}>
      <strong>Public TCP port {forward.publicPort}</strong>
      <dl>
        <Fact label="Goes to">{forward.service}:{forward.containerPort}</Fact>
        <Fact label="Protocol">{forward.proxyProtocol === "off" ? "Plain TCP" : `PROXY protocol ${forward.proxyProtocol}`}</Fact>
        <Fact label="Listener">{forward.listening ? "Listening" : "Unavailable"}</Fact>
        <Fact label="Backend">{error ? "Could not check" : !data ? "Checking…" : live?.backendReachable === undefined ? "Not checked" : live.backendReachable ? "Reachable" : "Unreachable"}</Fact>
      </dl>
      {forward.lastError && <Hint role="alert">{forward.lastError}</Hint>}
      <Warnings list={warningsFor(topology, "forward", String(forward.id))} />
      <Link to={`/instances/${forward.projectId}`}>Open project</Link>
    </div>
  );
}

function Body({ topology, peers, selection, onSelect }: Omit<Props, "onClose">) {
  const containerButton = (id: string, text: string) => (
    <button type="button" className={styles.link} onClick={() => onSelect({ type: "container", id })}>{text}</button>
  );

  if (selection.type === "container") {
    const c = topology.containers.find((item) => item.id === selection.id);
    if (!c) return <Hint>This container is gone.</Hint>;
    const routes = c.role === "nginx" ? topology.routes : topology.routes.filter((r) => r.containerId === c.id);
    const forwards = topology.forwards.filter((f) => f.containerId === c.id);
    return (
      <>
        <h4>{c.name}</h4>
        <Warnings list={warningsFor(topology, "container", c.id)} />
        <dl>
          <Fact label="State">{c.state}{c.health ? ` (${c.health})` : ""}</Fact>
          <Fact label="Image"><span className="wrap-anywhere">{c.image}</span></Fact>
          <Fact label="Container ports">{c.exposedPorts.join(", ") || "none declared"}</Fact>
          <Fact label="Published on the host">{c.published.map((p) => `${p.hostIp}:${p.hostPort} → ${p.containerPort}/${p.protocol}`).join(", ") || (c.hostNetwork ? "uses the host network" : "none")}</Fact>
        </dl>
        {c.projectId !== null && <Link to={`/instances/${c.projectId}`}>Open project</Link>}
        <h5>Addresses</h5>
        {c.networks.length === 0 && <Hint>Not on a Docker network.</Hint>}
        {c.networks.map((n) => (
          <div key={n.name} className={styles.block}>
            <button type="button" className={styles.link} onClick={() => onSelect({ type: "network", name: n.name })}>{n.name}</button>
            <div className="mono">{n.ip ?? "no address"}</div>
            {n.aliases.length > 0 && <Hint>Answers to {n.aliases.join(", ")}</Hint>}
          </div>
        ))}
        {routes.length > 0 && <h5>HTTP/S</h5>}
        {routes.map((r) => <RouteBlock key={r.id} topology={topology} route={r} />)}
        {forwards.length > 0 && <h5>Public TCP</h5>}
        {forwards.map((f) => <ForwardBlock key={f.id} topology={topology} forward={f} />)}
      </>
    );
  }

  if (selection.type === "forward") {
    const f = topology.forwards.find((item) => item.id === selection.id);
    if (!f) return <Hint>This forward was removed.</Hint>;
    return <><ForwardBlock topology={topology} forward={f} />{f.containerId && containerButton(f.containerId, "Show the container")}</>;
  }

  if (selection.type === "network") {
    const n = topology.networks.find((item) => item.name === selection.name);
    if (!n) return <Hint>This network is gone.</Hint>;
    const members = topology.containers.filter((c) => c.networks.some((at) => at.name === n.name));
    return (
      <>
        <h4>{n.name}</h4>
        <dl>
          <Fact label="Subnet">{n.subnets.join(", ") || "none"}</Fact>
          <Fact label="Gateway">{n.gateways.join(", ") || "none"}</Fact>
          <Fact label="Owner">{n.owner.label}</Fact>
          <Fact label="Driver">{n.driver}{n.internal ? ", internal" : ""}</Fact>
        </dl>
        <h5>Containers ({members.length})</h5>
        <ul className={styles.list}>{members.map((c) => (
          <li key={c.id}>{containerButton(c.id, c.name)} <span className="mono">{c.networks.find((at) => at.name === n.name)?.ip}</span></li>
        ))}</ul>
      </>
    );
  }

  if (selection.type === "group") {
    const members = topology.containers.filter((c) => c.group === selection.key);
    return (
      <>
        <h4>{selection.key}</h4>
        <ul className={styles.list}>{members.map((c) => (
          <li key={c.id}>{containerButton(c.id, c.name)} <span className="mono">{c.networks.map((n) => n.ip).filter(Boolean).join(", ") || c.state}</span></li>
        ))}</ul>
      </>
    );
  }

  if (selection.type === "peer") {
    const peer = peers.find((p) => p.id === selection.id);
    if (!peer) return <Hint>This peer was removed.</Hint>;
    const s = peer.summary;
    return (
      <>
        <h4>{peer.name}</h4>
        <dl>
          <Fact label="State">{(PEER_STATE[peer.status.state] ?? PEER_STATE.unknown).label}</Fact>
          <Fact label="Projects">{s ? `${s.projects.ready}/${s.projects.total} ready` : "Unavailable"}</Fact>
          <Fact label="Alerts">{s ? s.alerts.total : "Unavailable"}</Fact>
          {peer.summaryAt && <Fact label="Reported"><TimeAgo ts={peer.summaryAt} /></Fact>}
        </dl>
        <Hint>Peers do not report their containers or networks, so the map stops here.</Hint>
        <Link to={`/peers/${peer.id}`}>Open instance</Link>
      </>
    );
  }

  return (
    <>
      <h4>Ways into this server</h4>
      {topology.warnings.filter((w) => w.severity !== "info").length === 0 && <Hint>No warnings.</Hint>}
      <Warnings list={topology.warnings.filter((w) => w.severity !== "info")} />
      <h5>HTTP/S ({topology.routes.length})</h5>
      <ul className={styles.list}>{topology.routes.map((r) => (
        <li key={r.id} className="wrap-anywhere">{r.containerId ? containerButton(r.containerId, r.hostname) : r.hostname}{r.useSsl ? "" : " (plain HTTP)"}</li>
      ))}</ul>
      <h5>Public TCP ({topology.forwards.length})</h5>
      <ul className={styles.list}>{topology.forwards.map((f) => (
        <li key={f.id}><button type="button" className={styles.link} onClick={() => onSelect({ type: "forward", id: f.id })}>:{f.publicPort}</button> → {f.service}:{f.containerPort}</li>
      ))}</ul>
      <Hint>The map shows what Docker publishes, not whether a firewall blocks it.</Hint>
    </>
  );
}

export function DetailPanel({ onClose, ...props }: Props) {
  return (
    <aside className={styles.panel} aria-label="Details">
      <Button type="button" variant="ghost" size="xs" className={styles.close} onClick={onClose} aria-label="Close details"><X size={14} /></Button>
      <Body {...props} />
    </aside>
  );
}
