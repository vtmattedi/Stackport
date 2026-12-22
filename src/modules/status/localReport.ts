import { telemetryHealth, type Observation } from "../observability/telemetryHealth";
import { statusHub } from "./hub";
import type { StatusSnapshot } from "./types";
import { getDatabase } from "../../config/database";
import { decodeClassification, type ProjectClassification } from "../projects/classification";

type LocalReport = StatusSnapshot & {
  projects: (StatusSnapshot["projects"][number] & { classification: ProjectClassification | null })[];
  ageSeconds: number | null;
  stale: boolean;
  observedAt: number;
  telemetry: Record<string, Observation>;
};

/** Only for this instance's authenticated dashboard; exact group names are local inventory. */
export function localStatusReport(snapshot: StatusSnapshot | null = statusHub.peek()): LocalReport | null {
  if (!snapshot) return null;
  const groups = statusHub.rawGroups();
  const rows = getDatabase().prepare("SELECT i.id AS id, p.classification_json AS classification_json, i.environment AS environment FROM project_instances i JOIN projects p ON p.id = i.project_id WHERE p.classification_json IS NOT NULL OR i.environment IS NOT NULL")
    .all() as { id: number; classification_json: string | null; environment: string | null }[];
  const classifications = new Map(rows.map((row) => {
    const project = decodeClassification(row.classification_json);
    return [row.id, project || row.environment ? { purpose: project?.purpose ?? null, environment: row.environment, tags: project?.tags ?? [] } : null] as const;
  }));
  return {
    ...snapshot,
    projects: snapshot.projects.map((project) => ({ ...project, group: groups.get(project.id) ?? null, classification: classifications.get(project.id) ?? null })),
    ageSeconds: statusHub.ageSeconds(), stale: !statusHub.hasFreshSnapshot(),
    observedAt: Date.now(), telemetry: telemetryHealth(),
  };
}
