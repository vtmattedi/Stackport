import { getDatabase } from "../../config/database";
import { actionRegistry, projectRepoKey } from "../actions/registry";
import { getActiveDeployment } from "../deployments/history";
import { reserveDefaultHostnameIfEmpty, routeReservedHostname } from "../ingress/managedDomains";
import type { ProjectDomain } from "../ingress/domains";
import { getProjectOrThrow, ProjectAdminError } from "./operations";

export function projectImportPending(id: number): boolean {
  return getDatabase().prepare("SELECT import_pending FROM projects WHERE id = ?").pluck().get(id) === 1;
}

export function finishProjectImport(id: number, targets: { service: string; containerPort: number }[]): ProjectDomain | null {
  const db = getDatabase();
  return db.transaction(() => {
    const project = getProjectOrThrow(id);
    if (!projectImportPending(id)) return null;
    const deployment = getActiveDeployment(id);
    if (actionRegistry.get(projectRepoKey(id))?.status === "running" || !deployment || deployment.healthFailedAt) {
      throw new ProjectAdminError(409, "Finish a successful deployment before completing the import.");
    }
    const reserved = reserveDefaultHostnameIfEmpty(id, project.name);
    const routed = reserved ? routeReservedHostname(id, targets) : null;
    db.prepare("UPDATE projects SET import_pending = 0 WHERE id = ?").run(id);
    return routed;
  }).immediate();
}
