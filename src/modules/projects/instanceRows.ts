import { getDatabase } from "../../config/database";
import { newInstanceNaming } from "./workspace";

export interface NewInstanceRow {
  name: string;
  environment?: string | null;
  desiredBranch: string | null;
  internalPort?: number | null;
  healthCheckEndpoint?: string | null;
  healthCheckIntervalS?: number;
  deployTrigger?: string;
  envMode?: "independent" | "shared_primary";
  commentOnPullRequest?: boolean;
  /** Portable settings copied from the primary at creation. */
  copied?: Record<string, string | number | null>;
}

/** Inserts an instance row and gives it its folder and Compose name, built from the ID it was just given. Call inside a transaction. */
export function insertInstance(projectId: number, projectName: string, input: NewInstanceRow): number {
  const db = getDatabase();
  const now = new Date().toISOString();
  const copied = input.copied ?? {};
  const columns = ["project_id", "name", "environment", "desired_branch", "deploy_folder", "compose_name", "internal_port", "health_check_endpoint",
    "health_check_interval_s", "env_mode", "comment_on_pull_request", "created_at", "updated_at", ...Object.keys(copied), ...(input.deployTrigger ? ["deploy_trigger"] : [])];
  const placeholder = `pending-${projectId}-${Math.random().toString(36).slice(2)}`;
  const values = [projectId, input.name, input.environment ?? null, input.desiredBranch, placeholder, placeholder, input.internalPort ?? null, input.healthCheckEndpoint ?? null,
    input.healthCheckIntervalS ?? 0, input.envMode ?? "independent", input.commentOnPullRequest ? 1 : 0, now, now, ...Object.values(copied), ...(input.deployTrigger ? [input.deployTrigger] : [])];
  const instanceId = Number(db.prepare(`INSERT INTO project_instances (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...values).lastInsertRowid);
  const naming = newInstanceNaming(instanceId, projectName);
  db.prepare("UPDATE project_instances SET deploy_folder = ?, compose_name = ? WHERE id = ?").run(naming.deployFolder, naming.composeName, instanceId);
  return instanceId;
}
