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
  const rows = getDatabase().prepare("SELECT id, classification_json FROM projects WHERE classification_json IS NOT NULL")
    .all() as { id: number; classification_json: string }[];
  const classifications = new Map(rows.map((row) => [row.id, decodeClassification(row.classification_json)]));
  return {
    ...snapshot,
    projects: snapshot.projects.map((project) => ({ ...project, group: groups.get(project.id) ?? null, classification: classifications.get(project.id) ?? null })),
    ageSeconds: statusHub.ageSeconds(), stale: !statusHub.hasFreshSnapshot(),
    observedAt: Date.now(), telemetry: telemetryHealth(),
  };
}
