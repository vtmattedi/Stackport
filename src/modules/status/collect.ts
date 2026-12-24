import { getDatabase } from "../../config/database";
import { getContainerListCached } from "../../integrations/docker/statusCache";
import { actionEstimator } from "../actions/estimate";
import { DEPLOY_KINDS_SQL, actionRegistry } from "../actions/registry";
import { getNginxActiveStatusCached } from "../ingress/nginx/statusCache";
import { getStorageState } from "../maintenance/storage/operations";
import { labelIsTrue, parseLabels, parseNdjson } from "../observability/snapshots/system";
import { expectedComposeProjectName } from "../projects/workspace";
import { rowToInstance, type InstanceRow, INSTANCE_SELECT } from "../projects/types";
import { evaluateAlerts, type AlertInput } from "./alerts";
import { isHealthChecked } from "../deployments/health";
import { containerAction, isSettling } from "../deployments/settling";
import { containerCounts, deriveProjectState, healthOf, type ContainerFacts } from "./projectState";
import { proxyWatcher } from "./proxyWatch";
import { restartWatcher } from "./restarts";
import { projectTraffic } from "./requestStats";
import type { ActionStatus, Alert, HostStatus, StatusSnapshot } from "./types";
import { clean, finite } from "./types";
import { recordTelemetry } from "../observability/telemetryHealth";

/**
 * Builds the current StatusSnapshot from the app's own state. Every field is copied by name into the output types, so nothing a table gains
 * later reaches the stream unless it is added here on purpose (see types.ts). The Docker and Nginx reads go through the shared single-flight
 * caches, so a stream with many consumers costs the same as one.
 */

interface SampleRow {
  cpu_percent: number; mem_percent: number; mem_used_mb: number; mem_total_mb: number; load1: number;
  net_rx_bps: number | null; net_tx_bps: number | null; disk_used_pct: number | null; sampled_at: string;
}

function readHost(): HostStatus | null {
  const row = getDatabase().prepare("SELECT * FROM hardware_samples ORDER BY sampled_at DESC LIMIT 1").get() as SampleRow | undefined;
  if (!row) return null;
  const cpuPercent = finite(row.cpu_percent);
  const memPercent = finite(row.mem_percent);
  const memUsedMb = finite(row.mem_used_mb, 0);
  const memTotalMb = finite(row.mem_total_mb, 0);
  const load1 = finite(row.load1, 2);
  if (cpuPercent === null || memPercent === null || memUsedMb === null || memTotalMb === null || load1 === null) return null;
  return {
    cpuPercent,
    memPercent,
    memUsedMb,
    memTotalMb,
    load1,
    diskUsedPct: finite(row.disk_used_pct),
    netRxBps: finite(row.net_rx_bps, 0),
    netTxBps: finite(row.net_tx_bps, 0),
    sampledAt: row.sampled_at,
  };
}

interface ContainerRow extends ContainerFacts { id: string; name: string; status: string; composeProject: string | null }

/**
 * Whether the Nginx container is running, from the result of `docker inspect`. A container that does not exist makes inspect fail, and that
 * is "not running"; an inspect that failed for another reason (a timeout, Docker busy) says nothing, so the answer is unknown (null) and no
 * alert is raised on it.
 */
export function nginxRunningFrom(result: { ok: boolean; stdout: string; stderr: string }): boolean | null {
  if (result.ok) return result.stdout.trim() === "true";
  return /no such (object|container)/i.test(result.stderr) ? false : null;
}

/** Empty successful inventory differs from failed or malformed output. */
export function containerRowsFrom(result: { ok: boolean; stdout: string }): ContainerRow[] | null {
  if (!result.ok) return null;
  const entries = parseNdjson(result.stdout);
  const lines = result.stdout.trim().split("\n").filter(Boolean);
  if (entries.length !== lines.length || entries.some(entry =>
    !entry || typeof entry["Names"] !== "string" || !entry["Names"] ||
    typeof entry["State"] !== "string" || !entry["State"])) return null;
  return entries.map((entry): ContainerRow => {
    const labels = parseLabels(String(entry["Labels"] ?? ""));
    const status = String(entry["Status"] ?? "");
    return {
      id: String(entry["ID"] ?? ""),
      name: String(entry["Names"]),
      status,
      service: labels["com.docker.compose.service"] ?? String(entry["Names"]),
      health: /\(unhealthy\)/.test(status) ? "unhealthy" : /\(health: starting\)/.test(status) ? "starting" : /\(healthy\)/.test(status) ? "healthy" : null,
      restarts: null,
      state: String(entry["State"]),
      healthCheckIgnored: labelIsTrue(labels["com.stackport.health.ignore"]),
      composeProject: labels["com.docker.compose.project"] ?? null,
    };
  });
}

async function readContainers(): Promise<{ available: boolean; containers: ContainerRow[]; nginxRunning: boolean | null }> {
  // The version probe is cached until explicit invalidation. Actual inventory
  // results reveal daemon failure and recovery without restarting Stackport.
  const [list, nginx] = await Promise.all([getContainerListCached(), getNginxActiveStatusCached()]);
  const containers = containerRowsFrom(list);
  if (containers) {
    const loops = await restartWatcher.loops(containers.filter((container) => container.composeProject !== null && !container.healthCheckIgnored));
    for (const container of containers) container.restarts = loops.get(container.id) ?? null;
  }
  recordTelemetry("docker", containers === null ? "Docker inventory could not be collected." : null);
  return containers === null
    ? { available: false, containers: [], nginxRunning: null }
    : { available: true, containers, nginxRunning: nginxRunningFrom(nginx) };
}

/** The containers of one project: the Compose project named after its folder, or (older stacks) containers whose names start with it. */
export function containersOf(project: { composeName: string }, containers: ContainerRow[]): ContainerRow[] {
  const expected = expectedComposeProjectName(project);
  return containers.filter((container) => container.composeProject === expected || container.name.startsWith(`${expected}-`) || container.name.startsWith(`${expected}_`));
}

/** Each project's latest deploy-kind action, so "its latest deploy failed" is one lookup. */
function latestDeploys(): Map<number, { status: string; startedAt: string }> {
  const rows = getDatabase().prepare(`
    SELECT a.instance_id AS instance_id, a.status AS status, a.started_at AS started_at
    FROM actions a
    WHERE a.kind IN (${DEPLOY_KINDS_SQL}) AND a.instance_id IS NOT NULL
      AND a.started_at = (SELECT MAX(b.started_at) FROM actions b WHERE b.instance_id = a.instance_id AND b.kind IN (${DEPLOY_KINDS_SQL}))
  `).all() as { instance_id: number; status: string; started_at: string }[];
  return new Map(rows.map((row) => [row.instance_id, { status: row.status, startedAt: row.started_at }]));
}

export interface CollectedState {
  snapshot: StatusSnapshot;
  /** The alert conditions, before `since` is attached. */
  conditions: Omit<Alert, "since">[];
  /** Each project's group as stored. The snapshot's `group` is cut for the wire, which would make a long group name match nothing. */
  groups: Map<number, string | null>;
}

export async function collectStatus(now: number = Date.now()): Promise<CollectedState> {
  const rows = getDatabase().prepare(`${INSTANCE_SELECT} ORDER BY p.name ASC, i.id ASC`).all() as InstanceRow[];
  const projectRows = rows.map(rowToInstance);
  const [docker, traffic, storage] = await Promise.all([readContainers(), projectTraffic(), getStorageState()]);
  const deploys = latestDeploys();

  const reachable = new Set<number>();
  const projects: AlertInput["projects"] = rows.map((row) => {
    const project = rowToInstance(row);
    const containers = docker.available ? containersOf(project, docker.containers) : null;
    const latest = deploys.get(project.id);
    const facts = { paused: project.paused, lastStatus: project.lastStatus, healthFailures: row.health_failures, checked: isHealthChecked(row) };
    const counts = containerCounts(containers);
    if (!project.paused && counts.total > 0 && counts.running === counts.total) reachable.add(project.id);
    const { state, reason, unconfirmed } = deriveProjectState(facts, containers, {
      dockerAvailable: docker.available,
      action: containerAction(project.id),
      settling: isSettling(project.id, project.deployHealthGraceS),
      routes: proxyWatcher.routes(project.id),
    });
    return {
      id: project.id,
      name: clean(project.name),
      group: project.groupName ? clean(project.groupName) : null,
      state,
      reason: reason === null ? null : clean(reason, 160),
      containers: counts,
      health: healthOf(facts, containers),
      lastCheckedAt: project.lastCheckedAt,
      traffic: traffic?.get(project.id) ?? null,
      latestDeployFailedAt: latest?.status === "failed" ? latest.startedAt : null,
      unconfirmed: unconfirmed === true,
    };
  });
  if (docker.available) proxyWatcher.watch(reachable);

  const names = new Map(projects.map((project) => [project.id, project.name]));
  const running = actionRegistry.running();
  actionEstimator.prune(new Set(running.map((record) => record.id)));
  const actions: ActionStatus[] = running.map((record) => {
    const estimate = actionEstimator.estimate(record);
    return {
      id: record.id,
      kind: clean(record.kind, 40),
      projectId: record.projectId ?? null,
      projectName: record.projectId !== undefined ? names.get(record.projectId) ?? null : null,
      startedAt: record.startedAt,
      phase: record.phase,
      percent: estimate.percent,
      etaSeconds: estimate.etaSeconds,
      basis: estimate.basis,
    };
  });

  const conditions = evaluateAlerts({
    now,
    projects,
    host: { dockerAvailable: docker.available, nginxRunning: docker.nginxRunning, disk: { state: storage.state, freePct: storage.freePct } },
  });

  return {
    snapshot: {
      host: readHost(),
      // These two were needed for the alerts only; they are not part of a project's status.
      projects: projects.map(({ latestDeployFailedAt: _failedAt, unconfirmed: _unconfirmed, ...project }) => project),
      actions,
      alerts: [],
    },
    conditions,
    groups: new Map(projectRows.map((project) => [project.id, project.groupName])),
  };
}
