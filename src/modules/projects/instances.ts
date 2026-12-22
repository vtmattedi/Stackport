import { getDatabase } from "../../config/database";
import { INSTANCE_SELECT, rowToInstance, rowToProjectRecord, type InstanceContext, type InstanceRow, type ProjectRecord, type ProjectRow } from "./types";

/** The one way to read an instance with its project. Callers never join the two tables themselves. */
export function getInstanceRow(instanceId: number): InstanceRow | undefined {
  return getDatabase().prepare(`${INSTANCE_SELECT} WHERE i.id = ?`).get(instanceId) as InstanceRow | undefined;
}

export function getInstance(instanceId: number): InstanceContext | null {
  const row = getInstanceRow(instanceId);
  return row ? rowToInstance(row) : null;
}

/** Every instance of every project: the set the health checker, ingress, metrics and the poller work through. */
export function listInstances(): InstanceContext[] {
  return (getDatabase().prepare(`${INSTANCE_SELECT} ORDER BY p.name COLLATE NOCASE, (p.primary_instance_id = i.id) DESC, i.name COLLATE NOCASE, i.id`).all() as InstanceRow[]).map(rowToInstance);
}

/** A project's instances, its primary first. */
export function listProjectInstances(projectId: number): InstanceContext[] {
  return (getDatabase().prepare(`${INSTANCE_SELECT} WHERE i.project_id = ? ORDER BY (p.primary_instance_id = i.id) DESC, i.name COLLATE NOCASE, i.id`).all(projectId) as InstanceRow[]).map(rowToInstance);
}

export function getPrimaryInstance(projectId: number): InstanceContext | null {
  return listProjectInstances(projectId).find((instance) => instance.isPrimary) ?? null;
}

const PROJECT_WITH_COUNT = "SELECT p.*, (SELECT COUNT(*) FROM project_instances WHERE project_id = p.id) AS instance_count FROM projects p";

export function getProjectRecord(projectId: number): ProjectRecord | null {
  const row = getDatabase().prepare(`${PROJECT_WITH_COUNT} WHERE p.id = ?`).get(projectId) as (ProjectRow & { instance_count: number }) | undefined;
  return row ? rowToProjectRecord(row, row.instance_count) : null;
}

export function listProjectRecords(): ProjectRecord[] {
  return (getDatabase().prepare(`${PROJECT_WITH_COUNT} ORDER BY p.name COLLATE NOCASE, p.id`).all() as (ProjectRow & { instance_count: number })[])
    .map((row) => rowToProjectRecord(row, row.instance_count));
}

/** True when `instanceId` is one of `projectId`'s instances. Nested routes and tools check this before acting. */
export function instanceBelongsToProject(instanceId: number, projectId: number): boolean {
  return !!getDatabase().prepare("SELECT 1 FROM project_instances WHERE id = ? AND project_id = ?").get(instanceId, projectId);
}
