/* eslint-disable security/detect-non-literal-fs-filename -- proxy configuration paths use the deployment root, exposure ID, and config hash. */
import { execFile } from "child_process";
import { promisify } from "util";
import { createHash } from "crypto";
import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { getDatabase } from "../../config/database";
import { config } from "../../config/env";
import { logger } from "../../shared/logger";
import { INGRESS_NETWORK, isolatedNetworkName, NGINX_CONTAINER, upstreamAlias } from "../../shared/ingressNames";
import { ensureSharedIngressNetwork } from "./networks";
import { isIngressIsolated } from "./isolationState";
import { expectedComposeProjectName } from "../projects/workspace";
import { HAPROXY_IMAGE, HAPROXY_PORT, proxyAddressPool, renderTcpProxy, safeProxyPeer, type ProxyProtocol } from "./proxyProtocol";

const execFileAsync = promisify(execFile);
const PROXY_IMAGE = "alpine/socat:1.8.0.3";
const CONTAINER_PREFIX = "stackport-tcp-";
const projectOperations = new Map<number, Promise<unknown>>();

export function withProjectTcpOperation<T>(projectId: number, action: () => Promise<T>): Promise<T> {
  const previous = projectOperations.get(projectId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(action).finally(() => {
    if (projectOperations.get(projectId) === next) projectOperations.delete(projectId);
  });
  projectOperations.set(projectId, next);
  return next;
}

export function projectTcpOperationPending(projectId: number): boolean {
  return projectOperations.has(projectId);
}

interface TcpExposureRow {
  id: number;
  instance_id: number;
  public_port: number;
  service: string;
  container_port: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  proxy_protocol: ProxyProtocol;
  proxy_address: string | null;
  pending_spec: string | null;
}

export interface TcpExposure {
  id: number;
  projectId: number;
  publicPort: number;
  service: string;
  containerPort: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  proxyProtocol: ProxyProtocol;
  proxyAddress: string | null;
  backendTrust: "not-applicable" | "unverified";
}

export class TcpExposureError extends Error {
  constructor(public readonly statusCode: number, message: string) {
    super(message);
    this.name = "TcpExposureError";
  }
}

function fromRow(row: TcpExposureRow): TcpExposure {
  return {
    id: row.id,
    projectId: row.instance_id,
    publicPort: row.public_port,
    service: row.service,
    containerPort: row.container_port,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    proxyProtocol: row.proxy_protocol,
    proxyAddress: row.proxy_address,
    backendTrust: row.proxy_protocol === "off" ? "not-applicable" : "unverified",
  };
}

function containerName(id: number): string {
  return `${CONTAINER_PREFIX}${id}`;
}

async function docker(args: string[], timeout = 30_000): Promise<string> {
  try {
    const result = await execFileAsync("docker", args, { timeout, maxBuffer: 4 * 1024 * 1024 });
    return result.stdout;
  } catch (err) {
    const detail = err as Error & { stderr?: string; stdout?: string };
    throw new Error((detail.stderr || detail.stdout || detail.message).trim());
  }
}

export function listTcpExposures(projectId: number): TcpExposure[] {
  const rows = getDatabase().prepare(
    "SELECT * FROM tcp_exposures WHERE instance_id = ? ORDER BY public_port ASC"
  ).all(projectId) as TcpExposureRow[];
  return rows.map(fromRow);
}

export function listAllTcpExposures(): TcpExposure[] {
  return (getDatabase().prepare("SELECT * FROM tcp_exposures ORDER BY id ASC").all() as TcpExposureRow[]).map(fromRow);
}

export function listTcpServiceNames(projectId: number): string[] {
  const rows = getDatabase().prepare(
    "SELECT DISTINCT service FROM tcp_exposures WHERE instance_id = ? ORDER BY service ASC"
  ).all(projectId) as { service: string }[];
  return rows.map((row) => row.service);
}

export function insertTcpExposure(projectId: number, publicPort: number, service: string, containerPort: number, proxyProtocol: ProxyProtocol = "off", addressPool: string[] = []): TcpExposure {
  const now = new Date().toISOString();
  try {
    const db = getDatabase();
    return db.transaction(() => {
      const address = allocateProxyAddress(proxyProtocol, addressPool);
      const result = db.prepare(
        "INSERT INTO tcp_exposures (instance_id, public_port, service, container_port, created_at, updated_at, proxy_protocol, proxy_address) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).run(projectId, publicPort, service, containerPort, now, now, proxyProtocol, address);
      return fromRow(db.prepare("SELECT * FROM tcp_exposures WHERE id = ?").get(result.lastInsertRowid) as TcpExposureRow);
    }).immediate();
  } catch (err) {
    if (err instanceof Error && /UNIQUE constraint failed: tcp_exposures\.public_port/.test(err.message)) {
      throw new TcpExposureError(409, `Public TCP port ${publicPort} is already used by another StackPort exposure.`);
    }
    throw err;
  }
}

function allocateProxyAddress(protocol: ProxyProtocol, addresses: string[]): string | null {
  if (protocol === "off") return null;
  const used = new Set((getDatabase().prepare("SELECT proxy_address FROM tcp_exposures WHERE proxy_address IS NOT NULL").all() as { proxy_address: string }[]).map((row) => row.proxy_address));
  const address = addresses.find((candidate) => !used.has(candidate));
  if (!address) throw new TcpExposureError(409, "The project's ingress network has no available reserved proxy addresses.");
  return address;
}

export function projectUsesProxyProtocol(projectId: number): boolean {
  return !!getDatabase().prepare("SELECT 1 FROM tcp_exposures WHERE instance_id = ? AND (proxy_protocol <> 'off' OR pending_spec IS NOT NULL)").get(projectId);
}

export async function reservedProxyAddresses(projectId: number): Promise<string[]> {
  if (!isIngressIsolated(projectId)) throw new TcpExposureError(409, "Enable project ingress isolation before enabling PROXY protocol.");
  const db = getDatabase();
  if (!db.prepare("SELECT 1 FROM project_instances i JOIN projects p ON p.id = i.project_id WHERE i.id = ? AND p.compose_policy_enforced = 1 AND COALESCE(i.network_group, '') = ''").get(projectId)) {
    throw new TcpExposureError(409, "Enable Compose policy enforcement and leave the network group before enabling PROXY protocol.");
  }
  const network = JSON.parse(await docker(["network", "inspect", "--format", "{{json .}}", isolatedNetworkName(projectId)])) as {
    Labels?: Record<string, string>;
    IPAM?: { Config?: { Subnet: string; IPRange?: string }[] };
  };
  const pool = network.IPAM?.Config?.find((entry) => entry.Subnet.endsWith("/27"));
  if (network.Labels?.["com.stackport.isolated-project"] !== String(projectId) || !pool) {
    throw new TcpExposureError(409, "The project ingress network could not be verified.");
  }
  const addresses = proxyAddressPool(pool.Subnet);
  if (pool.IPRange !== addresses.dynamicRange) {
    throw new TcpExposureError(409, "This ingress network predates proxy reservations. Switch to shared ingress and back to isolated during a maintenance window.");
  }
  return addresses.reserved;
}

function setLastError(id: number, message: string | null): void {
  getDatabase().prepare("UPDATE tcp_exposures SET last_error = ?, updated_at = ? WHERE id = ?")
    .run(message, new Date().toISOString(), id);
}

export async function findPublishedPortConflict(publicPort: number, exceptContainer?: string): Promise<string | null> {
  const reserved = new Map<number, string>([[80, "StackPort HTTP ingress"], [443, "StackPort HTTPS ingress"], [config.port, "StackPort application"]]);
  if (reserved.has(publicPort)) return reserved.get(publicPort)!;

  let ids: string[];
  try {
    ids = (await docker(["ps", "-q"])).trim().split(/\s+/).filter(Boolean);
  } catch (err) {
    throw new TcpExposureError(503, `Docker is unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!ids.length) return null;
  const output = await docker(["inspect", "--format", "{{json .}}", ...ids]);
  for (const line of output.split(/\r?\n/).filter(Boolean)) {
    let info: { Name?: string; NetworkSettings?: { Ports?: Record<string, Array<{ HostPort?: string }> | null> } };
    try { info = JSON.parse(line); } catch { continue; }
    const name = (info.Name ?? "").replace(/^\//, "");
    if (name === exceptContainer) continue;
    for (const bindings of Object.values(info.NetworkSettings?.Ports ?? {})) {
      if (bindings?.some((binding) => Number(binding.HostPort) === publicPort)) return `container ${name || "unknown"}`;
    }
  }
  return null;
}

async function removeProxyContainer(id: number): Promise<void> {
  const name = containerName(id);
  try {
    const raw = await docker(["inspect", "--format", "{{json .Config.Labels}}", name]);
    const labels = JSON.parse(raw) as Record<string, string> | null;
    if (labels?.["com.stackport.managed"] !== "tcp-exposure" || labels?.["com.stackport.tcp-exposure-id"] !== String(id)) {
      throw new TcpExposureError(409, `Container name ${name} is already used by a container StackPort does not own.`);
    }
    await docker(["rm", "-f", name]);
  } catch (err) {
    if (!/No such (object|container)/i.test(err instanceof Error ? err.message : String(err))) throw err;
  }
}

/** Where the proxy connects: the service's alias on the network its project is reached on. */
function tcpAlias(exposure: TcpExposure): string {
  return upstreamAlias(exposure.projectId, exposure.service, isIngressIsolated(exposure.projectId));
}

function tcpTarget(exposure: TcpExposure): string {
  return `${tcpAlias(exposure)}:${exposure.containerPort}`;
}

/** The network the proxy sits on: the shared ingress network, or the project's own once it is isolated (P7). */
function proxyNetwork(exposure: TcpExposure): string {
  return isIngressIsolated(exposure.projectId) ? isolatedNetworkName(exposure.projectId) : INGRESS_NETWORK;
}

/** A proxy 1.3.0 started sits on a per-project network instead; it is recreated on the right one. */
export function tcpProxyIsOnNetwork(networks: Record<string, unknown> | undefined, network: string = INGRESS_NETWORK): boolean {
  return networks !== undefined && Object.prototype.hasOwnProperty.call(networks, network);
}

async function proxyIsCurrent(exposure: TcpExposure): Promise<boolean> {
  try {
    const raw = await docker(["inspect", "--format", "{{json .}}", containerName(exposure.id)]);
    const info = JSON.parse(raw) as {
      State?: { Running?: boolean };
      Config?: { Labels?: Record<string, string>; Image?: string };
      HostConfig?: { PortBindings?: Record<string, Array<{ HostPort?: string }> | null> };
      NetworkSettings?: { Networks?: Record<string, { IPAddress?: string }> };
    };
    const labels = info.Config?.Labels ?? {};
    const protocol = exposure.proxyProtocol;
    const binding = info.HostConfig?.PortBindings?.[`${protocol === "off" ? exposure.publicPort : HAPROXY_PORT}/tcp`];
    return info.State?.Running === true
      && tcpProxyIsOnNetwork(info.NetworkSettings?.Networks, proxyNetwork(exposure))
      && labels["com.stackport.managed"] === "tcp-exposure"
      && labels["com.stackport.tcp-exposure-id"] === String(exposure.id)
      && labels["com.stackport.project-id"] === String(exposure.projectId)
      && labels["com.stackport.tcp-target"] === tcpTarget(exposure)
      && (labels["com.stackport.proxy-protocol"] ?? "off") === protocol
      && info.Config?.Image === (protocol === "off" ? PROXY_IMAGE : HAPROXY_IMAGE)
      && (protocol === "off" || (info.NetworkSettings?.Networks?.[proxyNetwork(exposure)]?.IPAddress === exposure.proxyAddress
        && labels["com.stackport.proxy-config"] === proxyConfig(exposure).digest))
      && binding?.some((item) => Number(item.HostPort) === exposure.publicPort) === true;
  } catch (err) {
    if (/No such (object|container)/i.test(err instanceof Error ? err.message : String(err))) return false;
    throw err;
  }
}

function proxyConfig(exposure: TcpExposure): { content: string; digest: string } {
  if (exposure.proxyProtocol === "off") throw new Error("HAProxy configuration requires PROXY protocol.");
  const content = renderTcpProxy(tcpAlias(exposure), exposure.containerPort, exposure.proxyProtocol);
  return { content, digest: createHash("sha256").update(content).digest("hex") };
}

async function proxyRuntimeArgs(exposure: TcpExposure): Promise<{ flags: string[]; command: string[] }> {
  if (exposure.proxyProtocol === "off") {
    return {
      flags: ["-p", `${exposure.publicPort}:${exposure.publicPort}/tcp`],
      command: [PROXY_IMAGE, "-d", "-d", `TCP-LISTEN:${exposure.publicPort},fork,reuseaddr`, `TCP:${tcpTarget(exposure)}`],
    };
  }
  const { content, digest } = proxyConfig(exposure);
  const directory = path.join(path.dirname(path.resolve(config.deployRoot)), "tcp-proxy-config");
  const hostDirectory = config.hostDataDir ? path.join(config.hostDataDir, "tcp-proxy-config") : directory;
  await mkdir(directory, { recursive: true });
  const name = `${exposure.id}-${digest}.cfg`;
  await writeFile(path.join(directory, name), content, { mode: 0o644 });
  const mount = ["--mount", `type=bind,src=${path.join(hostDirectory, name)},dst=/usr/local/etc/haproxy/haproxy.cfg,readonly`];
  await docker(["run", "--rm", "--network", "none", ...mount, HAPROXY_IMAGE, "haproxy", "-c", "-f", "/usr/local/etc/haproxy/haproxy.cfg"], 120_000);
  return {
    flags: ["-p", `0.0.0.0:${exposure.publicPort}:${HAPROXY_PORT}/tcp`, "--ip", exposure.proxyAddress!, "--cap-drop", "ALL",
      "--log-driver", "json-file", "--log-opt", "max-size=5m", "--log-opt", "max-file=2",
      "--label", `com.stackport.proxy-protocol=${exposure.proxyProtocol}`, "--label", `com.stackport.proxy-config=${digest}`, ...mount],
    command: [HAPROXY_IMAGE, "haproxy", "-f", "/usr/local/etc/haproxy/haproxy.cfg"],
  };
}

async function verifyProxyBoundary(exposure: TcpExposure): Promise<void> {
  const pool = await reservedProxyAddresses(exposure.projectId);
  if (!exposure.proxyAddress || !pool.includes(exposure.proxyAddress)) throw new TcpExposureError(409, "Reserved proxy address no longer matches the ingress network.");
  const endpoints = JSON.parse(await docker(["network", "inspect", "--format", "{{json .Containers}}", proxyNetwork(exposure)])) as Record<string, { Name: string }> | null;
  const project = getDatabase().prepare("SELECT compose_name FROM project_instances WHERE id = ?").get(exposure.projectId) as { compose_name: string };
  const composeProject = expectedComposeProjectName(project);
  const proxyNames = new Set(listTcpExposures(exposure.projectId).map(({ id }) => containerName(id)));
  for (const [id, peer] of Object.entries(endpoints ?? {})) {
    if (peer.Name === NGINX_CONTAINER || peer.Name === containerName(exposure.id)) continue;
    const peerInfo = JSON.parse(await docker(["inspect", "--format", "{{json .}}", id])) as {
      Config?: { Labels?: Record<string, string> };
      HostConfig?: { Privileged?: boolean; CapAdd?: unknown; CapDrop?: unknown };
      NetworkSettings?: { Networks?: Record<string, unknown> };
    };
    const host = peerInfo.HostConfig;
    const labels = peerInfo.Config?.Labels;
    if (!labels?.["com.docker.compose.project"] && proxyNames.has(peer.Name) && labels?.["com.stackport.managed"] === "tcp-exposure"
      && labels["com.stackport.project-id"] === String(exposure.projectId)
      && peer.Name === containerName(Number(labels["com.stackport.tcp-exposure-id"]))) continue;
    if (labels?.["com.docker.compose.project"] !== composeProject) {
      throw new TcpExposureError(409, `Container "${peer.Name}" does not belong to the isolated project's Compose stack.`);
    }
    const networks = peerInfo.NetworkSettings?.Networks ?? {};
    if (host?.Privileged || !safeProxyPeer(host?.CapAdd, host?.CapDrop) || Object.hasOwn(networks, INGRESS_NETWORK)) {
      throw new TcpExposureError(409, `Container "${peer.Name}" must leave shared ingress and drop NET_RAW before enabling PROXY protocol.`);
    }
  }
}

export async function reconcileTcpExposure(exposure: TcpExposure): Promise<void> {
  const name = containerName(exposure.id);
  if (exposure.proxyProtocol !== "off") await verifyProxyBoundary(exposure);
  if (await proxyIsCurrent(exposure)) {
    setLastError(exposure.id, null);
    return;
  }
  const conflict = await findPublishedPortConflict(exposure.publicPort, name);
  if (conflict) {
    const message = `Port ${exposure.publicPort} is already published by ${conflict}.`;
    setLastError(exposure.id, message);
    throw new TcpExposureError(409, message);
  }

  const runtime = await proxyRuntimeArgs(exposure);
  await removeProxyContainer(exposure.id);
  try {
    // An isolated project's network is made by the switch (and re-made at start-up); here it only has to exist.
    if (!isIngressIsolated(exposure.projectId)) await ensureSharedIngressNetwork();
    await docker([
      "run", "-d", "--name", name, "--restart", "unless-stopped",
      "--read-only", "--security-opt", "no-new-privileges", "--pids-limit", "64", "--memory", "64m",
      "--network", proxyNetwork(exposure), ...runtime.flags,
      "--label", "com.stackport.managed=tcp-exposure",
      "--label", `com.stackport.tcp-exposure-id=${exposure.id}`,
      "--label", `com.stackport.project-id=${exposure.projectId}`,
      "--label", `com.stackport.tcp-target=${tcpTarget(exposure)}`,
      ...runtime.command,
    ], 120_000);
    if (!await proxyIsCurrent(exposure)) throw new Error("The TCP listener did not start with the requested configuration.");
    setLastError(exposure.id, null);
  } catch (err) {
    await removeProxyContainer(exposure.id).catch(() => undefined);
    const message = err instanceof Error ? err.message : String(err);
    setLastError(exposure.id, message);
    throw new TcpExposureError(/port is already allocated|address already in use/i.test(message) ? 409 : 502, message);
  }
}

export async function updateTcpExposure(current: TcpExposure, service: string, containerPort: number, protocol: ProxyProtocol, addresses: string[], prepareTarget: () => Promise<void>): Promise<TcpExposure> {
  const db = getDatabase();
  const address = protocol === "off" ? null : current.proxyAddress ?? allocateProxyAddress(protocol, addresses);
  const candidate = { ...current, service, containerPort, proxyProtocol: protocol, proxyAddress: address };
  // Persist the last committed spec until the replacement has been verified.
  if (!db.prepare("UPDATE tcp_exposures SET pending_spec = ?, proxy_address = COALESCE(proxy_address, ?) WHERE id = ? AND pending_spec IS NULL")
    .run(JSON.stringify({ service, containerPort, proxyProtocol: protocol, proxyAddress: address }), address, current.id).changes) {
    throw new TcpExposureError(409, "This TCP exposure already has an update pending.");
  }
  try {
    await prepareTarget();
    await reconcileTcpExposure(candidate);
    db.prepare("UPDATE tcp_exposures SET service = ?, container_port = ?, proxy_protocol = ?, proxy_address = ?, pending_spec = NULL WHERE id = ?")
      .run(service, containerPort, protocol, address, current.id);
    return listTcpExposures(current.projectId).find((item) => item.id === current.id)!;
  } catch (err) {
    try {
      await reconcileTcpExposure(current);
      db.prepare("UPDATE tcp_exposures SET pending_spec = NULL, proxy_address = ? WHERE id = ?").run(current.proxyAddress, current.id);
    } catch (recovery) {
      setLastError(current.id, `TCP update failed: ${String(err)}. Recovery failed: ${String(recovery)}`);
    }
    throw err;
  }
}

export async function deleteTcpExposure(projectId: number, exposureId: number): Promise<boolean> {
  const row = getDatabase().prepare("SELECT * FROM tcp_exposures WHERE id = ? AND instance_id = ?")
    .get(exposureId, projectId) as TcpExposureRow | undefined;
  if (!row) return false;
  if (row.pending_spec) throw new TcpExposureError(409, "This TCP exposure has an update pending.");
  await removeProxyContainer(exposureId);
  getDatabase().prepare("DELETE FROM tcp_exposures WHERE id = ? AND instance_id = ?").run(exposureId, projectId);
  return true;
}

export async function tcpListenerState(exposure: TcpExposure): Promise<"bound" | "unavailable" | "unknown"> {
  try { return await proxyIsCurrent(exposure) ? "bound" : "unavailable"; }
  catch { return "unknown"; }
}

export async function removeProjectTcpRuntime(projectId: number): Promise<void> {
  await withProjectTcpOperation(projectId, async () => {
    for (const exposure of listTcpExposures(projectId)) await removeProxyContainer(exposure.id);
  });
}

export async function reconcileAllTcpExposures(): Promise<void> {
  for (const projectId of new Set(listAllTcpExposures().map((exposure) => exposure.projectId))) {
    try {
      await reconcileProjectTcpExposures(projectId);
    } catch (err) {
      logger.error({ projectId, error: err instanceof Error ? err.message : String(err) }, "TCP exposure reconciliation failed");
    }
  }
}

export async function reconcileStoredTcpExposure(exposure: TcpExposure): Promise<void> {
  const db = getDatabase();
  const row = db.prepare("SELECT pending_spec FROM tcp_exposures WHERE id = ?").get(exposure.id) as Pick<TcpExposureRow, "pending_spec"> | undefined;
  if (!row) return;
  try {
    await reconcileTcpExposure(exposure);
  } catch (err) {
    if (exposure.proxyProtocol !== "off" && err instanceof TcpExposureError && err.statusCode === 409) {
      await removeProxyContainer(exposure.id).catch(() => undefined);
    }
    setLastError(exposure.id, (err as Error).message);
    throw err;
  }
  if (row.pending_spec) {
    db.prepare("UPDATE tcp_exposures SET pending_spec = NULL, proxy_address = CASE WHEN proxy_protocol = 'off' THEN NULL ELSE proxy_address END WHERE id = ?").run(exposure.id);
  }
}

export async function reconcileProjectTcpExposures(projectId: number): Promise<void> {
  await withProjectTcpOperation(projectId, async () => {
    const errors: unknown[] = [];
    for (const exposure of listTcpExposures(projectId)) {
      try { await reconcileStoredTcpExposure(exposure); }
      catch (err) { errors.push(err); }
    }
    if (errors.length) throw new Error(errors.map((err) => (err as Error).message).join("\n"));
  });
}
