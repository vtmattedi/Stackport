import { Resolver } from "dns/promises";
import { dockerRun, type DockerRun } from "../ingress/networks";
import { listAllRoutableProjectDomains, type ProjectDomain } from "../ingress/domains";
import { listAllTcpExposures, type TcpExposure } from "../ingress/tcp";
import { getCertbotStatus } from "../ingress/certificates/operations";
import { getNginxAppConfig } from "../ingress/nginx/appConfig";
import { NGINX_CONTAINER } from "../../shared/ingressNames";
import { logger } from "../../shared/logger";
import { SingleFlightCache } from "../../shared/singleFlightCache";
import { listProjectRefs, readNetworkOverview, type DockerNetworkInfo, type ProjectRef } from "./networks";

/**
 * What is connected to what on this host (Server > Network): containers with their addresses and published ports, the
 * networks they are on, and the ways in from outside (HTTP/S hostnames, public TCP forwards, any other published port).
 * Read only. Only named fields are taken from `docker inspect`: a container's environment never leaves it.
 */

export type ContainerRole = "nginx" | "tcp-proxy" | "stackport" | "project" | "other";

export interface PublishedPort { hostIp: string; hostPort: number; containerPort: number; protocol: string; public: boolean }

export interface TopologyContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  health: string | null;
  role: ContainerRole;
  projectId: number | null;
  /** The box it is drawn in: the project's name, the Compose project's, or why it is Stackport's. */
  group: string;
  service: string | null;
  networks: { name: string; ip: string | null; aliases: string[] }[];
  exposedPorts: string[];
  published: PublishedPort[];
  hostNetwork: boolean;
}

export interface TopologyRoute {
  id: string;
  hostname: string;
  projectId: number | null;
  /** Whose it is, named like a container's `group`. A project with no container at all still has its ways in. */
  group: string;
  service: string;
  containerPort: number | null;
  useSsl: boolean;
  certificate: { status: "valid" | "expiring" | "expired" | "missing" | "unknown"; expiresAt: string | null } | null;
  /** Where public DNS points the hostname. Not necessarily this server. Empty when it did not resolve. */
  addresses: string[];
  /** The running container nginx would reach, or null. */
  containerId: string | null;
}

export interface TopologyForward {
  id: number;
  publicPort: number;
  projectId: number;
  group: string;
  service: string;
  containerPort: number;
  proxyProtocol: TcpExposure["proxyProtocol"];
  lastError: string | null;
  listening: boolean;
  proxyContainerId: string | null;
  containerId: string | null;
}

export interface TopologyWarning {
  id: string;
  severity: "info" | "warning" | "error";
  target: { type: "route" | "forward" | "container"; id: string };
  message: string;
}

export interface Topology {
  generatedAt: string;
  networks: DockerNetworkInfo[];
  containers: TopologyContainer[];
  routes: TopologyRoute[];
  forwards: TopologyForward[];
  warnings: TopologyWarning[];
}

/** One line of JSON per container, with only these fields. */
const INSPECT_FORMAT = [
  `"Id":{{json .Id}}`, `"Name":{{json .Name}}`, `"Image":{{json .Config.Image}}`, `"State":{{json .State.Status}}`,
  `"Health":{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}}`,
  `"Compose":{{json (index .Config.Labels "com.docker.compose.project")}}`,
  `"Service":{{json (index .Config.Labels "com.docker.compose.service")}}`,
  `"Managed":{{json (index .Config.Labels "com.stackport.managed")}}`,
  `"NetworkMode":{{json .HostConfig.NetworkMode}}`, `"Networks":{{json .NetworkSettings.Networks}}`,
  `"Ports":{{json .NetworkSettings.Ports}}`, `"Exposed":{{json .Config.ExposedPorts}}`,
].join(",");

export interface RawContainer {
  Id: string; Name?: string; Image?: string; State?: string; Health?: string | null;
  Compose?: string; Service?: string; Managed?: string; NetworkMode?: string;
  Networks?: Record<string, { IPAddress?: string; Aliases?: string[] | null }> | null;
  Ports?: Record<string, { HostIp?: string; HostPort?: string }[] | null> | null;
  Exposed?: Record<string, unknown> | null;
}

/** Enough to keep one `docker inspect` answer well under the output limit. */
const INSPECT_BATCH = 30;

export async function readContainers(run: DockerRun): Promise<RawContainer[]> {
  const ids = (await run(["ps", "--all", "--quiet", "--no-trunc"])).split(/\s+/).filter(Boolean);
  const out: RawContainer[] = [];
  const inspect = async (batch: string[]): Promise<void> => {
    const text = await run(["inspect", "--type", "container", "--format", `{${INSPECT_FORMAT}}`, ...batch]);
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line) as RawContainer); } catch { /* a line that is not a container */ }
    }
  };
  for (let at = 0; at < ids.length; at += INSPECT_BATCH) {
    const batch = ids.slice(at, at + INSPECT_BATCH);
    try { await inspect(batch); }
    catch {
      // One container was removed since the list and Docker fails the whole call.
      for (const id of batch) await inspect([id]).catch(() => undefined);
    }
  }
  return out;
}

const LOOPBACK = /^(127\.|::1$)/;

/** Docker lists a binding once for IPv4 and once for IPv6; they are one published port. */
function publishedPorts(ports: RawContainer["Ports"]): PublishedPort[] {
  const found = new Map<string, PublishedPort>();
  for (const [key, bindings] of Object.entries(ports ?? {})) {
    const [port, protocol = "tcp"] = key.split("/");
    for (const binding of bindings ?? []) {
      const hostPort = Number(binding.HostPort);
      if (!hostPort) continue;
      const hostIp = binding.HostIp || "0.0.0.0";
      const open = !LOOPBACK.test(hostIp);
      const id = `${hostPort}/${protocol}/${open}`;
      if (!found.has(id)) found.set(id, { hostIp, hostPort, containerPort: Number(port), protocol, public: open });
    }
  }
  return [...found.values()].sort((a, b) => a.hostPort - b.hostPort);
}

export function describeContainer(raw: RawContainer, projects: ProjectRef[]): TopologyContainer {
  const name = (raw.Name ?? "").replace(/^\//, "") || raw.Id.slice(0, 12);
  const compose = raw.Compose || "";
  const project = compose ? projects.find((p) => p.compose_name === compose) : undefined;
  let role: ContainerRole = "other";
  let group = compose || "Standalone containers";
  if (name === NGINX_CONTAINER) { role = "nginx"; group = "Stackport"; }
  else if (raw.Managed === "tcp-exposure") { role = "tcp-proxy"; group = "TCP forwards"; }
  else if (project) { role = "project"; group = project.name; }
  else if (compose === "stackport" || name === "stackport") { role = "stackport"; group = "Stackport"; }
  return {
    id: raw.Id.slice(0, 12),
    name,
    image: raw.Image ?? "",
    state: raw.State ?? "unknown",
    health: raw.Health ?? null,
    role,
    projectId: project?.id ?? null,
    group,
    service: raw.Service || null,
    networks: Object.entries(raw.Networks ?? {})
      .filter(([network]) => network !== "host" && network !== "none")
      .map(([network, at]) => ({ name: network, ip: at.IPAddress || null, aliases: (at.Aliases ?? []).filter((alias) => !raw.Id.startsWith(alias)) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    exposedPorts: Object.keys(raw.Exposed ?? {}).sort((a, b) => parseInt(a, 10) - parseInt(b, 10)),
    published: publishedPorts(raw.Ports),
    hostNetwork: raw.NetworkMode === "host",
  };
}

export interface TopologyRecords {
  domains: ProjectDomain[];
  forwards: TcpExposure[];
  /** The hostname Stackport's own console is served on, when it has one. */
  app: { domain: string; useSsl: boolean; port: number } | null;
  certificates: Map<string, NonNullable<TopologyRoute["certificate"]>> | null;
  addresses: Map<string, string[]>;
}

export function buildTopology(raws: RawContainer[], networks: DockerNetworkInfo[], records: TopologyRecords, projects: ProjectRef[]): Topology {
  const containers = raws.map((raw) => describeContainer(raw, projects)).sort((a, b) => a.name.localeCompare(b.name));
  const running = (c: TopologyContainer): boolean => c.state === "running";
  const serving = (projectId: number, service: string): string | null => {
    const found = containers.filter((c) => c.projectId === projectId && c.service === service);
    return (found.find(running) ?? found[0])?.id ?? null;
  };
  const groupOf = (projectId: number): string => projects.find((p) => p.id === projectId)?.name ?? `Project ${projectId}`;
  const route = (id: string, hostname: string, rest: Pick<TopologyRoute, "projectId" | "group" | "service" | "containerPort" | "useSsl" | "containerId">): TopologyRoute => ({
    id, hostname, ...rest,
    certificate: records.certificates?.get(hostname.toLowerCase()) ?? null,
    addresses: records.addresses.get(hostname.toLowerCase()) ?? [],
  });

  const routes = records.domains.map((d) => route(`domain-${d.id}`, d.domain, {
    projectId: d.projectId, group: groupOf(d.projectId), service: d.service, containerPort: d.containerPort, useSsl: d.useSsl,
    containerId: d.service ? serving(d.projectId, d.service) : null,
  }));
  if (records.app) {
    routes.push(route("stackport", records.app.domain, {
      projectId: null, group: "Stackport", service: "stackport", containerPort: records.app.port, useSsl: records.app.useSsl,
      containerId: containers.find((c) => c.name === "stackport")?.id ?? null,
    }));
  }
  routes.sort((a, b) => a.hostname.localeCompare(b.hostname));

  const forwards: TopologyForward[] = records.forwards.map((f) => {
    const proxy = containers.find((c) => c.role === "tcp-proxy" && c.name === `stackport-tcp-${f.id}`);
    return {
      id: f.id, publicPort: f.publicPort, projectId: f.projectId, group: groupOf(f.projectId), service: f.service, containerPort: f.containerPort,
      proxyProtocol: f.proxyProtocol, lastError: f.lastError,
      listening: !!proxy && running(proxy) && proxy.published.some((p) => p.hostPort === f.publicPort),
      proxyContainerId: proxy?.id ?? null,
      containerId: serving(f.projectId, f.service),
    };
  }).sort((a, b) => a.publicPort - b.publicPort);

  return { generatedAt: new Date().toISOString(), networks, containers, routes, forwards, warnings: findWarnings(containers, routes, forwards) };
}

export function findWarnings(containers: TopologyContainer[], routes: TopologyRoute[], forwards: TopologyForward[]): TopologyWarning[] {
  const warnings: TopologyWarning[] = [];
  const add = (type: TopologyWarning["target"]["type"], id: string, code: string, severity: TopologyWarning["severity"], message: string): void => {
    warnings.push({ id: `${type}:${id}:${code}`, severity, target: { type, id }, message });
  };
  const byId = new Map(containers.map((c) => [c.id, c]));
  const down = (id: string | null): boolean => !id || byId.get(id)?.state !== "running";

  for (const r of routes) {
    if (!r.service || !r.containerPort) add("route", r.id, "no-route", "warning", `${r.hostname} has no service and port yet.`);
    else if (down(r.containerId)) add("route", r.id, "down", "error", `${r.hostname}: ${r.service} is not running.`);
    if (!r.useSsl) add("route", r.id, "http", "warning", `${r.hostname} allows plain HTTP, which is not encrypted.`);
    const status = r.certificate?.status;
    if (status === "missing") add("route", r.id, "cert", r.useSsl ? "error" : "warning", `${r.hostname} has no certificate.`);
    else if (status === "expired") add("route", r.id, "cert", "error", `The certificate for ${r.hostname} has expired.`);
    else if (status === "expiring") add("route", r.id, "cert", "warning", `The certificate for ${r.hostname} expires within 30 days.`);
  }
  for (const f of forwards) {
    const id = String(f.id);
    add("forward", id, "public", "warning", `TCP port ${f.publicPort} is public. ${f.service} is responsible for authentication and TLS.`);
    if (!f.listening || f.lastError) add("forward", id, "listener", "error", `TCP port ${f.publicPort}: the listener is unavailable.`);
    if (down(f.containerId)) add("forward", id, "down", "error", `TCP port ${f.publicPort}: ${f.service} is not running.`);
    if (f.proxyProtocol !== "off") add("forward", id, "trust", "info", `TCP port ${f.publicPort} sends PROXY protocol ${f.proxyProtocol}; Stackport cannot verify what the backend trusts.`);
  }
  const nginx = containers.find((c) => c.role === "nginx");
  if (nginx && nginx.state !== "running" && routes.length) add("container", nginx.id, "nginx", "error", "nginx is not running, so no hostname answers.");
  for (const c of containers) {
    // nginx's 80 and 443 and the forwards' ports are the ways in that Stackport itself manages.
    if (c.role === "nginx" || c.role === "tcp-proxy" || c.state !== "running") continue;
    const open = c.published.filter((p) => p.public);
    if (open.length) add("container", c.id, "published", "warning", `${c.name} publishes ${open.map((p) => `${p.hostPort}/${p.protocol}`).join(", ")} on the host, outside Stackport's ingress.`);
    if (c.hostNetwork) add("container", c.id, "host-network", "warning", `${c.name} uses the host's network: any port it listens on is open on the host.`);
  }
  const rank = { error: 0, warning: 1, info: 2 };
  // nginx first: nothing else matters while every hostname is out.
  return warnings.sort((a, b) => rank[a.severity] - rank[b.severity] || Number(b.target.id === nginx?.id) - Number(a.target.id === nginx?.id));
}

/** Public DNS, not the container's: `lookup` would answer from /etc/hosts and Docker's resolver. */
async function resolveAddresses(hostnames: string[]): Promise<Map<string, string[]>> {
  const resolver = new Resolver({ timeout: 2000, tries: 1 });
  const found = await Promise.all(hostnames.map(async (name): Promise<[string, string[]]> => {
    const [v4, v6] = await Promise.all([resolver.resolve4(name).catch(() => []), resolver.resolve6(name).catch(() => [])]);
    return [name, [...v4, ...v6]];
  }));
  return new Map(found);
}

const addressCache = new Map<string, { at: number; addresses: string[] }>();
const ADDRESS_TTL_MS = 5 * 60_000;

async function cachedAddresses(hostnames: string[]): Promise<Map<string, string[]>> {
  const now = Date.now();
  const stale = hostnames.filter((name) => now - (addressCache.get(name)?.at ?? 0) > ADDRESS_TTL_MS);
  for (const [name, addresses] of await resolveAddresses(stale)) addressCache.set(name, { at: now, addresses });
  return new Map(hostnames.map((name) => [name, addressCache.get(name)?.addresses ?? []]));
}

async function readCertificates(): Promise<TopologyRecords["certificates"]> {
  try {
    const status = await getCertbotStatus();
    return new Map(status.entries.map((e) => [e.domain.toLowerCase(), { status: e.status, expiresAt: e.expiresAt }]));
  } catch (err) {
    // Unknown is not "missing": the map then says nothing about certificates.
    logger.warn({ reason: err instanceof Error ? err.message : String(err) }, "topology.certificates.failed");
    return null;
  }
}

async function readTopology(): Promise<Topology> {
  const projects = listProjectRefs();
  const domains = [...listAllRoutableProjectDomains().values()].flat();
  const app = getNginxAppConfig();
  const published = app.enabled && app.domain ? { domain: app.domain, useSsl: app.useSsl, port: app.port } : null;
  const hostnames = [...domains.map((d) => d.domain), ...(published ? [published.domain] : [])].map((name) => name.toLowerCase());
  const [raws, overview, certificates, addresses] = await Promise.all([
    readContainers(dockerRun), readNetworkOverview(dockerRun, projects), readCertificates(), cachedAddresses(hostnames),
  ]);
  return buildTopology(raws, overview.networks, { domains, forwards: listAllTcpExposures(), app: published, certificates, addresses }, projects);
}

const topologyCache = new SingleFlightCache<Topology>(readTopology, 10_000);

export function getTopology(): Promise<Topology> {
  return topologyCache.get();
}
