import { auditLog } from "../../shared/logger";
import { actionRegistry, projectRepoKey, type ActionRecord } from "../actions/registry";
import { deployProject } from "./operations";

/**
 * Queues the first deploy of a newly created instance. The instance row is already committed, so a failed deploy leaves
 * an instance the operator can fix, redeploy or delete; nothing is rolled back.
 */
export function queueInstanceFirstDeploy(instanceId: number, user: string): ActionRecord | null {
  return actionRegistry.tryStart(projectRepoKey(instanceId), "deploy", { projectId: instanceId, triggeredBy: "manual" }, async () => {
    const result = await deployProject(instanceId, "manual", null);
    auditLog(user, "instance.first-deploy", String(instanceId), result.ok ? "ok" : "fail", { repoPath: result.repoPath });
    return { ok: result.ok, output: result.output };
  }) ?? null;
}
