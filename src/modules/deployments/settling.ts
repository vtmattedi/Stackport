import { actionRegistry, DEPLOY_ACTION_KINDS } from "../actions/registry";

/**
 * Whether an instance's containers are being changed on purpose, or were a moment ago. A stopped container or a failed check means
 * something else then than it does an hour later: the app is starting, not broken.
 */

/** Actions that stop, start or replace a project's containers and leave them running. */
const CONTAINER_KINDS = new Set<string>([...DEPLOY_ACTION_KINDS, "restart", "redeploy-service", "network", "backup", "backup-recovery"]);
export const changesContainers = (kind: string): boolean => CONTAINER_KINDS.has(kind);

/** After Stackport itself starts, Nginx and the projects may still be coming up with it. */
const BOOT_MS = 60_000;
let bootedAt: number | null = null;
const changedAt = new Map<number, number>();

export function noteBoot(now: number = Date.now()): void {
  bootedAt = now;
}

/** The kind of the action that is changing this instance's containers now, or null. */
export function containerAction(instanceId: number): string | null {
  return actionRegistry.running().find((record) => record.projectId === instanceId && changesContainers(record.kind))?.kind ?? null;
}

export function noteContainersChanged(instanceId: number, now: number = Date.now()): void {
  changedAt.set(instanceId, now);
}

/** Its first check passed: from here a failure counts. */
export function settled(instanceId: number): void {
  changedAt.delete(instanceId);
}

/** Within `graceS` of its containers changing (the same time a deploy waits for the health check), or while an action is changing them. */
export function isSettling(instanceId: number, graceS: number, now: number = Date.now()): boolean {
  if (bootedAt !== null && now - bootedAt < BOOT_MS) return true;
  const since = changedAt.get(instanceId);
  if (since !== undefined) {
    if (now - since < graceS * 1000) return true;
    changedAt.delete(instanceId);
  }
  return containerAction(instanceId) !== null;
}
