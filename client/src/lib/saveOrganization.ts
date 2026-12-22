import { api } from "../api/client";
import type { Instance, ProjectClassification, UpdateInstanceInput } from "../api/types";

/**
 * Saves what a settings form edits across the two owners. Group, purpose and tags belong to the project; the
 * environment and the instance's own settings belong to the instance. Returns the instance as saved.
 */
export async function saveInstanceSettings(
  instance: Pick<Instance, "id" | "projectId">,
  organization: { groupName?: string | null; classification?: ProjectClassification | null },
  instanceChange: UpdateInstanceInput = {},
): Promise<Instance> {
  const { groupName, classification } = organization;
  if (groupName !== undefined || classification !== undefined) {
    await api.updateProject(instance.projectId, {
      ...(groupName !== undefined ? { groupName } : {}),
      ...(classification !== undefined ? { classification: classification ? { ...classification, environment: null } : null } : {}),
    });
  }
  const change: UpdateInstanceInput = { ...instanceChange, ...(classification !== undefined ? { environment: classification?.environment ?? null } : {}) };
  return Object.keys(change).length > 0 ? api.updateInstance(instance.id, change) : api.getInstance(instance.id);
}
