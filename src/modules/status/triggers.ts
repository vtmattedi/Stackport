import { invalidateContainers } from "../../integrations/docker/statusCache";
import { logger } from "../../shared/logger";
import { actionRegistry } from "../actions/registry";
import { healthChecker } from "../deployments/health";
import { changesContainers, noteBoot, noteContainersChanged } from "../deployments/settling";
import { statusHub } from "./hub";
import { proxyWatcher } from "./proxyWatch";

/** A project's containers were replaced, restarted or resumed: look at everything about it again, now. */
export function projectChanged(instanceId: number): void {
  noteContainersChanged(instanceId);
  proxyWatcher.changed(instanceId);
  healthChecker.containersChanged(instanceId).catch((err: unknown) => logger.error({ err, projectId: instanceId }, "health check failed"));
  statusNow();
}

/** Collects the status again without waiting for the next round, with a fresh container list. */
export function statusNow(): void {
  invalidateContainers();
  statusHub.refreshSoon();
}

/** The dashboard follows what happens instead of a timer: an action starting or ending, a health check, a look at the proxy. */
export function startStatusTriggers(): () => void {
  noteBoot();
  const stop = [
    actionRegistry.onStart(() => statusHub.refreshSoon()),
    actionRegistry.onFinish((record) => {
      if (record.projectId !== undefined && record.ok && changesContainers(record.kind)) projectChanged(record.projectId);
      else {
        proxyWatcher.lookSoon();
        statusNow();
      }
    }),
    healthChecker.onResult(() => statusHub.refreshSoon()),
    proxyWatcher.onChange(() => statusHub.refreshSoon()),
  ];
  proxyWatcher.start();
  return () => {
    for (const off of stop) off();
    proxyWatcher.stop();
  };
}
