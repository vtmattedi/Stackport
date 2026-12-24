import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../../api/client";
import type { Topology, TopologyContainer, TopologyForward, TopologyRoute, TopologyWarning } from "../../../api/types";
import { Button } from "../../../components/ui/button";
import { Panel } from "../../../components/ui/panel";
import { formatShortDateTime } from "../../../lib/format";
import { forwardKey, isRunning, lookList, networkTitle, routeKey, serviceName, warningSelection, warningsFor, type MapBlock, type Selection } from "./model";
import styles from "./NetworkMap.module.scss";

interface BodyProps { topology: Topology; blocks: MapBlock[]; selection: Selection; onSelect: (selection: Selection) => void }

/** Details of whatever was opened on the map. Following a link inside it keeps a way back. */
export function DetailPanel({ topology, blocks, selection, onSelect }: { topology: Topology; blocks: MapBlock[]; selection: Selection | null; onSelect: (selection: Selection | null) => void }) {
  const [trail, setTrail] = useState<Selection[]>([]);
  // What was open stays drawn while the panel slides away.
  const [shown, setShown] = useState<Selection | null>(selection);
  useEffect(() => { if (selection) setShown(selection); else setTrail([]); }, [selection]);
  const current = selection ?? shown;
  if (!current) return null;
  const { title, description } = heading(topology, blocks, current);
  return (
    <Panel open={selection !== null} onOpenChange={(open) => { if (!open) onSelect(null); }} title={title} description={description}>
      {trail.length > 0 && <Button type="button" variant="ghost" size="sm" className="mb-2 -ml-2" onClick={() => { onSelect(trail[trail.length - 1]!); setTrail(trail.slice(0, -1)); }}><ArrowLeft size={15} />Back</Button>}
      <div className={styles.details}>
        <Body topology={topology} blocks={blocks} selection={current} onSelect={(next) => { setTrail([...trail, current]); onSelect(next); }} />
      </div>
    </Panel>
  );
}

const findWay = (topology: Topology, blocks: MapBlock[], key: string) => ({
  way: blocks.flatMap(({ projects }) => projects).flatMap(({ ways }) => ways).find((way) => way.key === key),
  route: topology.routes.find((route) => routeKey(route) === key),
  forward: topology.forwards.find((forward) => forwardKey(forward.id) === key),
});

function heading(topology: Topology, blocks: MapBlock[], selection: Selection): { title: string; description: string } {
  switch (selection.type) {
    case "internet": return { title: "Ways into this server", description: "Everything that answers from outside. A firewall in front of the server may still block some of it." };
    case "container": {
      const container = topology.containers.find(({ id }) => id === selection.id);
      return { title: container ? serviceName(container) : "Container", description: container ? container.role === "nginx" ? "Receives every hostname and passes it on" : `Container of ${container.group}` : "No longer on this server" };
    }
    case "way": {
      const { way, route, forward } = findWay(topology, blocks, selection.key);
      return { title: way?.title ?? "Way in", description: route ? `Hostname of ${route.group}` : forward ? `Public port of ${forward.group}` : way ? "Opened by the container itself, so nginx does not protect it" : "No longer there" };
    }
    case "project": return { title: blocks.flatMap(({ projects }) => projects).find(({ key }) => key === selection.key)?.name ?? "Project", description: "Its ways in and its containers" };
    case "network": return { title: networkTitle(selection.name), description: "Containers on the same network can reach each other" };
  }
}

function Body(props: BodyProps) {
  const { topology, blocks, selection, onSelect } = props;
  if (selection.type === "internet") return <Internet {...props} />;
  if (selection.type === "network") return <NetworkDetails topology={topology} name={selection.name} onSelect={onSelect} />;
  if (selection.type === "container") {
    const container = topology.containers.find(({ id }) => id === selection.id);
    return container ? <Container container={container} {...props} /> : <p>This container was removed.</p>;
  }
  if (selection.type === "way") {
    const { way, route, forward } = findWay(topology, blocks, selection.key);
    if (!way) return <p>This way in was removed.</p>;
    const target = topology.containers.find(({ id }) => id === way.containerId);
    return <>
      {route ? <Route topology={topology} route={route} /> : forward ? <Forward topology={topology} forward={forward} />
        : <><Warnings list={target ? warningsFor(topology, "container", target.id) : []} /><Facts rows={[["Goes to", way.target]]} /></>}
      <section><h3>Leads to</h3>{target ? <Containers list={[target]} onSelect={onSelect} /> : <p>No container is there to answer.</p>}</section>
    </>;
  }
  const project = blocks.flatMap(({ projects }) => projects).find(({ key }) => key === selection.key);
  if (!project) return <p>This project was removed.</p>;
  return <>
    {project.instanceId !== null && <div className={styles.actions}><Button asChild variant="outline"><Link to={`/instances/${project.instanceId}`}>Open project</Link></Button><Button asChild variant="outline"><Link to={`/instances/${project.instanceId}/domains`}>{project.ways.length ? "Domains and ports" : "Add a hostname"}</Link></Button></div>}
    <section><h3>Ways in</h3>{project.ways.length ? <Ways list={project.ways} onSelect={onSelect} /> : <p>None. Only containers on the same network reach it.</p>}</section>
    <section><h3>Containers</h3>{project.containers.length ? <Containers list={project.containers} onSelect={onSelect} /> : <p>None yet.</p>}</section>
  </>;
}

function Warnings({ list }: { list: TopologyWarning[] }) {
  if (!list.length) return null;
  return <ul className={styles.notes}>{list.map(({ id, severity, message }) => <li key={id} data-tone={severity}>{message}</li>)}</ul>;
}

function Facts({ rows }: { rows: [string, React.ReactNode][] }) {
  return <dl className={styles.facts}>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function Open({ title, detail, onClick }: { title: string; detail: React.ReactNode; onClick: () => void }) {
  return <li><button type="button" onClick={onClick}><span>{title}</span><small>{detail}</small></button></li>;
}

function Containers({ list, network, onSelect }: { list: TopologyContainer[]; network?: string; onSelect: BodyProps["onSelect"] }) {
  return <ul className={styles.links}>{list.map((container) => <Open key={container.id} title={network ? container.name : serviceName(container)} onClick={() => onSelect({ type: "container", id: container.id })}
    detail={!isRunning(container) ? container.state : <span className="mono">{container.networks.find((at) => network ? at.name === network : at.ip)?.ip ?? "No address"}</span>} />)}</ul>;
}

function Ways({ list, onSelect }: { list: { key: string; title: string; target: string }[]; onSelect: BodyProps["onSelect"] }) {
  return <ul className={styles.links}>{list.map(({ key, title, target }) => <Open key={key} title={title} detail={target} onClick={() => onSelect({ type: "way", key })} />)}</ul>;
}

const CERTIFICATE = { valid: "Valid", expiring: "Expires soon", expired: "Expired", missing: "None", unknown: "Not known" };

/** Reachability is asked when the panel opens, because each check runs inside nginx. */
function Route({ topology, route }: { topology: Topology; route: TopologyRoute }) {
  const checkable = route.projectId !== null && !!route.service;
  const { data, error } = useQuery({ queryKey: ["system", "topology", "health", route.projectId], queryFn: () => api.getProjectIngressHealth(route.projectId!), enabled: checkable, retry: false });
  const found = data?.routes.find(({ domain }) => domain === route.hostname);
  const url = `${route.useSsl ? "https" : "http"}://${route.hostname}`;
  const expires = route.certificate?.expiresAt;
  return <>
    <div className={styles.actions}>
      <Button asChild variant="outline"><a href={url} target="_blank" rel="noreferrer"><ExternalLink size={15} />Open the site</a></Button>
      <Button asChild variant="outline"><Link to={route.projectId === null ? "/domains/console" : `/instances/${route.projectId}/domains`}>Edit hostname</Link></Button>
    </div>
    <Warnings list={warningsFor(topology, "route", route.id)} />
    <Facts rows={[
      ["Goes to", route.service && route.containerPort ? <span className="mono">{route.service}:{route.containerPort}</span> : "No service chosen"],
      ...(checkable ? [["nginx can reach it", error ? "Could not check" : !data ? "Checking…" : !found ? "Not checked" : found.reachable ? "Yes" : `No. ${found.detail}`] as [string, React.ReactNode]] : []),
      ["Certificate", `${CERTIFICATE[route.certificate?.status ?? "unknown"]}${expires ? `, until ${formatShortDateTime(expires, "")}` : ""}`],
      ["DNS points to", route.addresses.length ? <span className="mono">{route.addresses.join(", ")}</span> : "Nothing found"],
    ]} />
  </>;
}

function Forward({ topology, forward }: { topology: Topology; forward: TopologyForward }) {
  const { data, error } = useQuery({ queryKey: ["system", "topology", "tcp", forward.projectId], queryFn: () => api.listTcpExposures(forward.projectId), retry: false });
  const live = data?.find(({ id }) => id === forward.id);
  return <>
    <div className={styles.actions}><Button asChild variant="outline"><Link to={`/instances/${forward.projectId}/domains`}>Edit port</Link></Button></div>
    <Warnings list={warningsFor(topology, "forward", String(forward.id))} />
    {forward.lastError && <p role="alert">{forward.lastError}</p>}
    <Facts rows={[
      ["Goes to", <span className="mono">{forward.service}:{forward.containerPort}</span>],
      ["Listening", forward.listening ? "Yes" : "No"],
      ["The service answers", error ? "Could not check" : !data ? "Checking…" : live?.backendReachable === undefined ? "Not checked" : live.backendReachable ? "Yes" : "No"],
      ["Passes on visitors' addresses", forward.proxyProtocol === "off" ? "No" : `Yes, PROXY protocol ${forward.proxyProtocol}`],
    ]} />
  </>;
}

function Container({ container, topology, blocks, onSelect }: { container: TopologyContainer } & BodyProps) {
  const ways = blocks.flatMap(({ projects }) => projects).flatMap(({ ways }) => ways).filter((way) => container.role === "nginx" ? way.kind === "hostname" : way.containerId === container.id);
  return <>
    {container.projectId !== null && <div className={styles.actions}><Button asChild variant="outline"><Link to={`/instances/${container.projectId}`}>Open project</Link></Button><Button asChild variant="outline"><Link to={`/instances/${container.projectId}/logs`}>Logs</Link></Button></div>}
    <Warnings list={warningsFor(topology, "container", container.id)} />
    <Facts rows={[
      ["State", `${container.state}${container.health ? `, ${container.health}` : ""}`],
      ["Name", <span className="mono">{container.name}</span>],
      ["Image", <span className="mono">{container.image}</span>],
      ["Ports inside", container.exposedPorts.length ? <span className="mono">{container.exposedPorts.join(", ")}</span> : "None declared"],
      ["Ports on the server", container.hostNetwork ? "Every port it opens" : container.published.length ? container.published.map((port) => <div key={`${port.hostIp}${port.hostPort}${port.protocol}`}><span className="mono">{port.hostPort} → {port.containerPort}/{port.protocol}</span>{!port.public && ", this server only"}</div>) : "None"],
    ]} />
    <section><h3>Ways in</h3>{ways.length ? <Ways list={ways} onSelect={onSelect} /> : <p>None from outside.</p>}</section>
    <section><h3>Networks</h3>{container.networks.length ? <ul className={styles.links}>{container.networks.map(({ name, ip, aliases }) => (
      <Open key={name} title={networkTitle(name)} detail={<><span className="mono">{ip ?? "No address"}</span>{aliases.length > 0 && `, answers to ${aliases.join(", ")}`}</>} onClick={() => onSelect({ type: "network", name })} />
    ))}</ul> : <p>{container.hostNetwork ? "It uses the server's own network." : "None."}</p>}</section>
  </>;
}

function NetworkDetails({ topology, name, onSelect }: { topology: Topology; name: string; onSelect: BodyProps["onSelect"] }) {
  const network = topology.networks.find((item) => item.name === name);
  if (!network) return <p>This network was removed.</p>;
  const members = topology.containers.filter(({ networks }) => networks.some((at) => at.name === name));
  return <>
    <Facts rows={[
      ["Docker's name", <span className="mono">{network.name}</span>],
      ["Belongs to", network.owner.label],
      ["Addresses", <span className="mono">{network.subnets.join(", ") || "None"}</span>],
      ["Gateway", <span className="mono">{network.gateways.join(", ") || "None"}</span>],
      ["Reaches the internet", network.internal ? "No" : "Yes"],
    ]} />
    <section><h3>Containers</h3>{members.length ? <Containers list={members} network={name} onSelect={onSelect} /> : <p>None attached.</p>}</section>
  </>;
}

function Internet({ topology, blocks, onSelect }: BodyProps) {
  const ways = blocks.flatMap(({ projects }) => projects).flatMap((project) => project.ways.map((way) => ({ ...way, target: `${project.name}, ${way.target}` })));
  const look = lookList(topology);
  const open = ways.filter(({ kind }) => kind !== "hostname");
  return <>
    {look.length > 0 && <section><h3>To look at</h3><ul className={styles.links}>{look.map(({ warning, more }) => <li key={warning.id}><button type="button" data-tone={warning.severity} onClick={() => onSelect(warningSelection(warning))}><span>{warning.message}</span>{more > 0 && <small>And {more} more</small>}</button></li>)}</ul></section>}
    <section><h3>Open ports</h3>{open.length ? <Ways list={open} onSelect={onSelect} /> : <p>Only nginx&apos;s own.</p>}</section>
    <section><h3>Hostnames</h3>{ways.length > open.length ? <Ways list={ways.filter(({ kind }) => kind === "hostname")} onSelect={onSelect} /> : <p>None yet.</p>}</section>
  </>;
}
