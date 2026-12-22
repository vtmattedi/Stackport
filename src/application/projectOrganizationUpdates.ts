import { getDatabase } from "../config/database";
import { getInstance } from "../modules/projects/instances";
import { statusHub } from "../modules/status/hub";
import { emitProjectDataUpdate, emitProjectInventoryChanged } from "./realtime";

/** Publishes committed project metadata to every instance of each project, on the channels the dashboards already use. */
export function publishProjectOrganization(projectIds: readonly number[], membershipChanged: ReadonlySet<number>): void {
  const select = getDatabase().prepare("SELECT i.id AS id, p.group_name AS group_name FROM project_instances i JOIN projects p ON p.id = i.project_id WHERE p.id = ?");
  const groups = new Map<number, string | null>();
  for (const projectId of projectIds) {
    for (const row of select.all(projectId) as { id: number; group_name: string | null }[]) {
      if (membershipChanged.has(projectId)) groups.set(row.id, row.group_name);
      const instance = getInstance(row.id);
      if (instance) emitProjectDataUpdate(instance.id, instance);
    }
  }
  statusHub.organizationChanged(groups);
  emitProjectInventoryChanged();
}
