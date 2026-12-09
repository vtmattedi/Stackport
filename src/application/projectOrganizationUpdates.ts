import { getDatabase } from "../config/database";
import { rowToProject, type ProjectRow } from "../modules/projects/types";
import { statusHub } from "../modules/status/hub";
import { emitProjectDataUpdate, emitProjectInventoryChanged } from "./realtime";

/** Publish committed metadata, including inherited branch changes, using the existing dashboards' channels. */
export function publishProjectOrganization(projectIds: readonly number[], membershipChanged: ReadonlySet<number>): void {
  const select = getDatabase().prepare("SELECT * FROM projects WHERE id = ? OR branch_parent_id = ?");
  const groups = new Map<number, string | null>();
  const emitted = new Set<number>();
  for (const id of projectIds) {
    const rows = select.all(id, id) as ProjectRow[];
    for (const row of rows) {
      if (membershipChanged.has(id)) groups.set(row.id, row.group_name);
      if (emitted.has(row.id)) continue;
      emitted.add(row.id);
      emitProjectDataUpdate(row.id, rowToProject(row));
    }
  }
  statusHub.organizationChanged(groups);
  emitProjectInventoryChanged();
}
