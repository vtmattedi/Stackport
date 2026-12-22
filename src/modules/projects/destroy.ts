import fs from "fs";
import path from "path";
import type Database from "better-sqlite3";
import { getDatabase } from "../../config/database";
import { logger } from "../../shared/logger";
import { deleteProjectActionLogs } from "../actions/log";
import { disableWebhook } from "../automation/githubWebhooks";
import { DockerVolumeEngine, type VolumeEngine } from "../backup/volumeEngine";
import { healthChecker } from "../deployments/health";
import { leaveNetworkGroup, stopAndPurgeProject } from "../deployments/operations";
import { currentVolumeRoots, managedVolumesRoot } from "../deployments/compose/managedVolumes";
import { dockerRun, removeIngressNetwork } from "../ingress/networks";
import { removeIsolatedNetworkQuietly } from "../ingress/isolation";
import { removeProjectTcpRuntime } from "../ingress/tcp";
import { cleanupProjectCertificates, listProjectCertificates, markCertificateRemoving } from "../ingress/certificates/projectExports";
import { getInstance, listProjectInstances } from "./instances";
import { projectRepoDir } from "./workspace";

export type DestroyOutcome = { ok: true } | { ok: false; error: string };

export interface DestroyDeps {
  engine: () => Promise<VolumeEngine | null>;
}

const defaultDeps: DestroyDeps = { engine: () => DockerVolumeEngine.create() };

/** Projects being deleted: no instance may be added to one, and its instances are paused so no deploy starts, until the deletion ends. */
const deleting = new Set<number>();

export function isProjectBeingDeleted(projectId: number): boolean {
  return deleting.has(projectId);
}

/** Removes a tree even when the process may not own all of it: the privileged helper deletes what it cannot. */
async function removeTree(target: string, helper: { engine: VolumeEngine | null; hostPath?: string }): Promise<void> {
  try {
    fs.rmSync(target, { recursive: true, force: true });
    return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EACCES" && code !== "EPERM" && code !== "ENOTEMPTY") throw error;
  }
  if (!helper.engine) throw new Error(`${target} holds files this process cannot remove, and Docker is not reachable to remove them.`);
  await helper.engine.remove({ kind: "bind", hostPath: helper.hostPath ?? target });
  fs.rmSync(target, { recursive: true, force: true });
}

/**
 * Permanently removes one instance and everything it owns: its containers and Docker volumes, managed data directories, checkout, env
 * files, routes, certificates, TCP proxies, networks, logs and history. There is no way to keep its data. Resources of other instances
 * and of the project (the repository binding, the webhook while another instance uses it) are left alone. Nothing is removed from the
 * database until the runtime cleanup has succeeded, so a failure can be retried.
 *
 * The primary instance is not deleted this way: it goes with its project (see `destroyProject`).
 */
export async function destroyInstance(instanceId: number, options: { allowPrimary?: boolean; db?: Database.Database; deps?: DestroyDeps } = {}): Promise<DestroyOutcome> {
  const db = options.db ?? getDatabase();
  const deps = options.deps ?? defaultDeps;
  const instance = getInstance(instanceId);
  if (!instance) return { ok: false, error: "Instance not found" };
  if (instance.isPrimary && !options.allowPrimary) return { ok: false, error: "The primary instance is deleted with its project." };

  const certificates = listProjectCertificates(instanceId);
  const repoPath = projectRepoDir(instance);
  try {
    const containers = (await dockerRun(["ps", "-a", "-q", "--filter", `label=com.docker.compose.project=${instance.composeName}`])).trim();
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- repoPath is the instance checkout inside the managed deployments directory.
    if (containers && instance.composeFile && fs.existsSync(repoPath)) {
      // `down -v`: the volumes go with it. Failing here leaves the instance intact so the deletion can be retried.
      const purge = await stopAndPurgeProject(instanceId);
      if (!purge.ok) return { ok: false, error: purge.output || "Could not stop the instance and remove its volumes." };
    } else if (containers) {
      // The checkout or Compose file is gone, so `compose down` cannot run. Remove what carries the instance's Compose label instead.
      await dockerRun(["rm", "-f", "-v", ...containers.split(/\s+/)]);
      const volumes = (await dockerRun(["volume", "ls", "-q", "--filter", `label=com.docker.compose.project=${instance.composeName}`])).trim();
      if (volumes) await dockerRun(["volume", "rm", "-f", ...volumes.split(/\s+/)]);
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  if (certificates.length) {
    try {
      for (const certificate of certificates) markCertificateRemoving(certificate);
      await cleanupProjectCertificates(instanceId);
      if (listProjectCertificates(instanceId).length) return { ok: false, error: "Detach the managed certificate mounts before deleting the instance." };
    } catch (err) {
      return { ok: false, error: `Could not clean up managed certificates: ${String(err)}` };
    }
  }
  await leaveNetworkGroup({ id: instanceId, composeName: instance.composeName }).catch(() => undefined);
  try {
    await removeProjectTcpRuntime(instanceId);
  } catch (err) {
    return { ok: false, error: `Could not remove the instance's TCP proxies: ${err instanceof Error ? err.message : String(err)}` };
  }
  // The hook belongs to the project: it is removed with the last instance that deploys from pushes.
  if (instance.webhook || (options.allowPrimary && instance.isPrimary)) {
    // The project's own deletion removes the hook whatever trigger the last instance had.
    const warning = await disableWebhook(instanceId, undefined, options.allowPrimary && instance.isPrimary ? { force: true } : {});
    if (warning) logger.warn({ instance: instance.name, warning }, "webhook");
  }
  try {
    const engine = await deps.engine().catch(() => null);
    const roots = currentVolumeRoots();
    const volumes = managedVolumesRoot(roots, instanceId);
    await removeTree(path.resolve(volumes.container), { engine, hostPath: volumes.host });
    // The checkout's host path: the same place under the host's data root.
    const checkoutHost = path.posix.join(roots.hostDataRoot.replace(/\\/g, "/"), path.relative(roots.containerDataRoot, repoPath).split(path.sep).join("/"));
    await removeTree(repoPath, { engine, hostPath: checkoutHost });
  } catch (err) {
    return { ok: false, error: `Could not remove the instance's data: ${err instanceof Error ? err.message : String(err)}` };
  }
  // Action rows go with the instance (ON DELETE CASCADE); their log files don't.
  deleteProjectActionLogs(instanceId);
  // A project's primary cannot be deleted on its own: it leaves with the project row, which takes its instance rows with it.
  if (instance.isPrimary) db.prepare("DELETE FROM projects WHERE id = ?").run(instance.projectId);
  else db.prepare("DELETE FROM project_instances WHERE id = ?").run(instanceId);
  healthChecker.unschedule(instanceId);
  void removeIngressNetwork(instanceId);
  void removeIsolatedNetworkQuietly(instanceId);
  return { ok: true };
}

/**
 * Deletes a project with all of its instances and their data. Instances are removed one at a time, secondaries first, so the primary's
 * shared env files outlive the instances that read them. If one fails the others stay as they are; the project keeps its instances,
 * paused, and the deletion can be repeated.
 */
export async function destroyProject(projectId: number, options: { db?: Database.Database; deps?: DestroyDeps } = {}): Promise<DestroyOutcome> {
  const db = options.db ?? getDatabase();
  const instances = listProjectInstances(projectId);
  if (!instances.length) {
    const exists = db.prepare("SELECT 1 FROM projects WHERE id = ?").get(projectId);
    if (!exists) return { ok: false, error: "Project not found" };
    db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
    return { ok: true };
  }
  deleting.add(projectId);
  try {
    db.prepare("UPDATE project_instances SET paused = 1 WHERE project_id = ?").run(projectId);
    for (const instance of [...instances].sort((a, b) => Number(a.isPrimary) - Number(b.isPrimary) || a.id - b.id)) {
      const outcome = await destroyInstance(instance.id, { ...options, db, allowPrimary: true });
      if (!outcome.ok) return { ok: false, error: `${instance.instanceName}: ${outcome.error}` };
    }
    return { ok: true };
  } finally {
    deleting.delete(projectId);
  }
}
