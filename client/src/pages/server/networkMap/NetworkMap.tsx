import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, EthernetPort, Globe, Link2, Lock, LockOpen, Search, Server, TriangleAlert } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../../api/client";
import type { Topology, TopologyContainer } from "../../../api/types";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Input } from "../../../components/ui/input";
import { Segmented } from "../../../components/ui/segmented";
import { useMediaQuery, usePhone } from "../../../hooks/useMediaQuery";
import { PEER_STATE } from "../../../lib/peerState";
import { usePeers } from "../../../lib/usePeers";
import listStyles from "../../projects/ProjectList.module.scss";
import { DetailPanel } from "./DetailPanel";
import {
  buildMap, filterBlocks, INGRESS_NETWORK, isRunning, litWays, lookList, networkTitle, plural, serviceName, warningSelection,
  type MapBlock, type MapFilter, type MapProject, type Selection, type Way,
} from "./model";
import { useWires } from "./useWires";
import styles from "./NetworkMap.module.scss";

const same = (a: Selection | null, b: Selection): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Server > Network: every way in from outside, and the containers each one reaches. */
export function NetworkMap({ actions }: { actions: React.ReactNode }) {
  const { data: topology, error } = useQuery({ queryKey: ["system", "topology"], queryFn: () => api.getTopology(), refetchInterval: 30_000, retry: false });
  const [filter, setFilter] = useState<MapFilter>({ query: "", show: "all" });
  const model = useMemo(() => topology && buildMap(topology), [topology]);

  if (!topology || !model) {
    return <><div className={listStyles.toolbar}>{actions}</div>{error
      ? <Alert variant="destructive"><AlertDescription>The network could not be read: {error.message}</AlertDescription></Alert>
      : <p className={styles.empty}>Reading the network…</p>}</>;
  }
  const count = (show: MapFilter["show"]) => filterBlocks(topology, model.blocks, { query: "", show }).reduce((sum, { projects }) => sum + projects.length, 0);
  return (
    <>
      <div className={listStyles.toolbar}>
        {actions}
        <div className={listStyles.search}><Search size={15} aria-hidden="true" /><Input type="search" value={filter.query} onChange={(event) => setFilter({ ...filter, query: event.target.value })} aria-label="Search the map" placeholder="Search name, address, port or hostname" /></div>
        <Segmented label="Show" value={filter.show} onChange={(show) => setFilter({ ...filter, show })}
          options={[{ value: "all", label: "Everything" }, { value: "look", label: "Needs a look", count: count("look") }, { value: "ports", label: "Open ports", count: count("ports") }]} />
      </div>
      {error && <Alert variant="destructive"><AlertDescription>Could not refresh. This is the last map that loaded.</AlertDescription></Alert>}
      <MapView topology={topology} nginx={model.nginx} all={model.blocks} filter={filter} />
    </>
  );
}

function MapView({ topology, nginx, all, filter }: { topology: Topology; nginx: TopologyContainer | null; all: MapBlock[]; filter: MapFilter }) {
  const [pointed, setPointed] = useState<Selection | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const root = useRef<HTMLDivElement>(null);
  const requests = useRequests();

  const blocks = useMemo(() => filterBlocks(topology, all, filter), [topology, all, filter]);
  const reached = blocks.filter(({ projects }) => projects.some(({ ways }) => ways.length > 0));
  const inside = blocks.filter((block) => !reached.includes(block));
  const signature = useMemo(() => JSON.stringify(blocks.map(({ projects }) => projects.map(({ key, ways, containers }) => [key, ways.map((way) => way.key + way.containerId), containers.map(({ id }) => id)]))), [blocks]);
  const wires = useWires(root, signature);
  const lit = useMemo(() => litWays(blocks, nginx?.id ?? null, pointed ?? selection), [blocks, nginx, pointed, selection]);
  const tones = new Map(blocks.flatMap(({ projects }) => projects.flatMap(({ ways }) => ways.map((way) => [way.key, way] as const))));

  // The gate says what the server lets in, whatever the filter shows.
  const openPorts = new Set(all.flatMap(({ projects }) => projects.flatMap(({ ways }) => ways.filter(({ kind }) => kind !== "hostname").map(({ key }) => key)))).size;

  const point = (target: Selection) => ({
    onPointerEnter: (event: React.PointerEvent) => { if (event.pointerType === "mouse") setPointed(target); },
    onPointerLeave: () => setPointed(null),
    onFocus: () => setPointed(target),
    onBlur: () => setPointed(null),
    onClick: () => setSelection(target),
  });
  const parts: Parts = { topology, point, requests, on: pointed ?? selection };
  const up = nginx !== null && isRunning(nginx);
  const ports = nginx?.published.filter((port) => port.public).map(({ hostPort }) => hostPort) ?? [];

  return (
    <>
      <div ref={root} className={styles.map} data-lit={lit.size > 0 || undefined}>
        <svg className={styles.wires} aria-hidden="true">
          <path d={wires.trunks.direct} className={styles.trunk} />
          <path d={wires.trunks.nginx} className={styles.trunk} />
          <path d={wires.gate} data-tone={up ? "ok" : "error"} />
          {wires.list.map(({ key, branch, link }) => <path key={key} d={branch + link} data-tone={tones.get(key)?.tone} />)}
          {wires.list.filter(({ key }) => lit.has(key)).map(({ key, path }) => <g key={key} className={styles.lit}>
            {tones.get(key)?.kind === "hostname" && <path d={wires.gate} />}<path d={path} />
          </g>)}
          {!still && up && wires.list.map(({ key, path, length }) => {
            const way = tones.get(key);
            const busy = way?.kind === "hostname" && way.containerId ? requests?.get(way.title.toLowerCase()) ?? 0 : 0;
            // Busier hostnames move faster; the pace otherwise depends on how far there is to go.
            return busy > 0 && <circle key={key} r={2.5}><animateMotion dur={`${Math.max(1.4, length / (110 + 60 * Math.log10(busy))).toFixed(1)}s`} repeatCount="indefinite" path={path} /></circle>;
          })}
        </svg>

        <div className={styles.top}>
          <div className={styles.gates}>
            <button type="button" className={styles.gate} data-internet data-measure {...point({ type: "internet" })}>
              <Globe size={22} aria-hidden="true" /><span><strong>Internet</strong><small>{plural(topology.routes.length, "hostname")}, {plural(openPorts, "open port")}</small></span>
            </button>
            <button type="button" className={styles.gate} data-nginx data-measure data-tone={up ? undefined : "error"} {...point(nginx ? { type: "container", id: nginx.id } : { type: "internet" })}>
              <Server size={20} aria-hidden="true" /><span><strong>nginx</strong><small>{up ? ports.length ? `Listening on ${ports.join(" and ")}` : "No public port" : nginx ? `Not running (${nginx.state})` : "Not running"}</small></span>
            </button>
          </div>
          <Summary topology={topology} onOpen={setSelection} />
        </div>

        {reached.map((block) => <Block key={block.key} block={block} {...parts} />)}
        {blocks.length === 0 && <p className={styles.empty}>{filter.query || filter.show !== "all" ? "Nothing matches." : "No containers on this server yet."}</p>}
        {inside.length > 0 && (
          <section className={styles.inside} aria-labelledby="inside-heading">
            <h2 id="inside-heading">No way in from outside</h2>
            <div>{inside.map((block) => <Block key={block.key} block={block} {...parts} />)}</div>
          </section>
        )}
      </div>
      <Peers />
      <DetailPanel topology={topology} blocks={all} selection={selection} onSelect={setSelection} />
    </>
  );
}

interface Parts {
  topology: Topology;
  point: (target: Selection) => React.ButtonHTMLAttributes<HTMLButtonElement>;
  requests: ReadonlyMap<string, number> | null;
  on: Selection | null;
}

/** Requests per hostname in the last 24 hours, or null when the proxy's log cannot be read. */
function useRequests(): ReadonlyMap<string, number> | null {
  const { data } = useQuery({ queryKey: ["system", "topology", "requests"], queryFn: () => api.getNginxMetrics({ period: "24h" }), refetchInterval: 60_000, retry: false });
  return useMemo(() => data?.available ? new Map((data.domains ?? []).map(({ host, requests }) => [host.toLowerCase(), requests])) : null, [data]);
}

function Summary({ topology, onOpen }: { topology: Topology; onOpen: (selection: Selection) => void }) {
  const [all, setAll] = useState(false);
  // Fewer on a phone, where the list comes before the map.
  const shown = usePhone() ? 2 : 4;
  const look = lookList(topology);
  const running = topology.containers.filter(isRunning).length;
  const ingress = topology.networks.find(({ name }) => name === INGRESS_NETWORK);
  return (
    <section className={styles.summary} aria-labelledby="look-heading">
      <h2 id="look-heading">{look.length ? `${plural(look.length, "thing")} to look at` : "Nothing needs a look"}</h2>
      {look.length > 0 && <ul>{(all ? look : look.slice(0, shown)).map(({ warning, more }) => (
        <li key={warning.id}><button type="button" data-tone={warning.severity} onClick={() => onOpen(warningSelection(warning))}><TriangleAlert size={15} aria-label={warning.severity === "error" ? "Problem" : "Warning"} /><span>{warning.message}{more > 0 && <small> And {more} more.</small>}</span><ChevronRight size={15} aria-hidden="true" /></button></li>
      ))}</ul>}
      {look.length > shown && <button type="button" className={styles.text} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${look.length}`}</button>}
      <p>{running} of {plural(topology.containers.length, "container")} running on {plural(topology.networks.length, "network")}.{ingress && <> nginx reaches projects over <button type="button" className={styles.text} onClick={() => onOpen({ type: "network", name: ingress.name })}>{ingress.name}</button>.</>}</p>
    </section>
  );
}

function Block({ block, ...parts }: { block: MapBlock } & Parts) {
  const { topology, point, on } = parts;
  if (!block.shared.length) return <Project project={block.projects[0]!} {...parts} />;
  return (
    <section className={styles.cluster} aria-label={`Share the network ${block.shared.map(networkTitle).join(", ")}`}>
      <div className={styles.frame} aria-hidden="true" data-on={on?.type === "network" && block.shared.includes(on.name) || undefined} />
      <header><Link2 size={15} aria-hidden="true" /><span>Can reach each other over</span>{block.shared.map((name) => (
        <button key={name} type="button" className={styles.chip} {...point({ type: "network", name })}>{networkTitle(name)} <span className="mono">{topology.networks.find((network) => network.name === name)?.subnets[0]}</span></button>
      ))}</header>
      {block.projects.map((project) => <Project key={project.key} project={project} {...parts} />)}
    </section>
  );
}

const WAY_ICON = { hostname: Lock, forward: EthernetPort, published: EthernetPort, host: EthernetPort };
const WAY_NOTE = { hostname: "", forward: "Public", published: "Skips nginx", host: "Skips nginx" };

function wayNote(way: Way, plain: boolean, requests: ReadonlyMap<string, number> | null): string {
  if (way.kind !== "hostname") return WAY_NOTE[way.kind];
  if (plain) return "Plain HTTP";
  const count = requests?.get(way.title.toLowerCase());
  return count ? `${count.toLocaleString("en-US")} requests in 24 h` : "";
}

function Project({ project, topology, point, requests, on }: { project: MapProject } & Parts) {
  const subnets = project.networks.map((name) => ({ name, subnet: topology.networks.find((network) => network.name === name)?.subnets[0] }));
  return (
    <div className={styles.project} data-reached={project.ways.length > 0 || undefined}>
      {project.ways.length > 0 && <ul className={styles.ways} aria-label={`Ways into ${project.name}`}>{project.ways.map((way) => {
        const plain = way.kind === "hostname" && !topology.routes.some((route) => route.useSsl && `route:${route.id}` === way.key);
        const Icon = plain ? LockOpen : WAY_ICON[way.kind];
        const target: Selection = { type: "way", key: way.key };
        const note = wayNote(way, plain, requests);
        return <li key={way.key}><button type="button" className={styles.way} data-way={way.key} data-via={way.kind === "hostname" ? "nginx" : "direct"} data-to={way.containerId ?? undefined} data-measure data-tone={way.tone} data-on={same(on, target) || undefined} {...point(target)}>
          <Icon size={16} aria-hidden="true" /><span><strong title={way.title}>{way.title}</strong><small>{way.target}{note && ` · ${note}`}</small></span>
        </button></li>;
      })}</ul>}
      <section className={styles.box} data-measure aria-label={project.name}>
        <header>
          <button type="button" className={styles.name} {...point({ type: "project", key: project.key })}>{project.name}</button>
          {subnets.map(({ name, subnet }) => <button key={name} type="button" className={styles.chip} title={name} {...point({ type: "network", name })}><span className="mono">{subnet ?? name}</span></button>)}
        </header>
        {project.containers.length === 0 ? <p>No container yet. It appears after the first deploy.</p> : <ul>{project.containers.map((container) => {
          const target: Selection = { type: "container", id: container.id };
          const member = on?.type === "network" && container.networks.some(({ name }) => name === on.name);
          const address = container.networks.find(({ name, ip }) => ip && name !== INGRESS_NETWORK) ?? container.networks.find(({ ip }) => ip);
          const state = !isRunning(container) ? container.state : container.health === "unhealthy" ? "unhealthy" : null;
          return <li key={container.id}><button type="button" className={styles.container} data-container={container.id} data-on={member || same(on, target) || undefined} data-state={state ? isRunning(container) ? "bad" : "stopped" : "up"} {...point(target)}>
            <i aria-hidden="true" /><span title={container.name}>{serviceName(container)}{state && <em>{state}</em>}</span>
            <span className="mono">{address?.ip ?? (container.hostNetwork ? "host network" : "")}</span>
            <span className="mono">{container.exposedPorts.map((port) => `:${port.replace("/tcp", "")}`).slice(0, 3).join(" ")}</span>
          </button></li>;
        })}</ul>}
      </section>
    </div>
  );
}

/** Paired servers report their status but not their networks, so each is a door to its own page. */
function Peers() {
  const peers = usePeers().data?.controlling ?? [];
  if (!peers.length) return null;
  return (
    <section className={styles.peers} aria-labelledby="peers-heading">
      <h2 id="peers-heading">Paired servers</h2>
      <ul>{peers.map(({ id, name, status, summary }) => (
        <li key={id}><Link to={`/peers/${id}`} data-tone={status.state === "online" ? "ok" : "error"}><Server size={18} aria-hidden="true" /><span><strong>{name}</strong><small>{(PEER_STATE[status.state] ?? PEER_STATE.unknown).label}{summary && `, ${summary.projects.ready} of ${plural(summary.projects.total, "project")} ready`}</small></span><ChevronRight size={16} aria-hidden="true" /></Link></li>
      ))}</ul>
      <p>Their own network maps open on those servers.</p>
    </section>
  );
}
