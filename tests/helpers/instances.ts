import type { InstanceContext } from "../../src/modules/projects/types";
import { createProject as createProjectWithInstance, updateInstance, updateProject as updateProjectFields, requireInstance } from "../../src/modules/projects/operations";

/** Creates a project and returns its primary instance, the unit most runtime code works with. */
export function createProject(input: Parameters<typeof createProjectWithInstance>[0]): InstanceContext {
  return createProjectWithInstance(input).instance;
}

const PROJECT_FIELDS = new Set(["groupName", "classification", "name", "githubRepo", "credentialId", "githubCredentialId", "composePolicyEnforced", "hardenedDefaults"]);

/** Applies a mixed patch to an instance: project-level fields go to its project, the rest to the instance. */
export function updateProject(instanceId: number, patch: Record<string, unknown>): InstanceContext {
  const instance = requireInstance(instanceId);
  const projectPatch: Record<string, unknown> = {};
  const instancePatch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) (PROJECT_FIELDS.has(key) && !(key === "name" && !instance.isPrimary) ? projectPatch : instancePatch)[key] = value;
  // A classification carries the environment, which belongs to the instance; the project keeps the purpose and tags.
  const classification = patch["classification"];
  if (classification && typeof classification === "object" && "environment" in classification) instancePatch["environment"] = (classification as { environment: unknown }).environment;
  if (Object.keys(projectPatch).length > 0) updateProjectFields(instance.projectId, projectPatch);
  if (Object.keys(instancePatch).length > 0) updateInstance(instanceId, instancePatch);
  return requireInstance(instanceId);
}

const PROJECT_COLUMNS = new Set(["name", "source_type", "github_repo", "github_repository_id", "github_installation_id", "github_auth_mode", "credential_id", "github_credential_id",
  "group_name", "classification_json", "favorite", "import_pending", "compose_policy_enforced", "hardened_defaults", "branches_json", "branches_fetched_at",
  "hook_public_id", "hook_secret_enc", "github_hook_id", "hook_status", "hook_last_delivery_at", "created_at", "updated_at"]);

function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0; let quote = ""; let current = "";
  for (const ch of text) {
    if (quote) { current += ch; if (ch === quote) quote = ""; continue; }
    if (ch === "'" || ch === '"') { quote = ch; current += ch; continue; }
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { parts.push(current.trim()); current = ""; continue; }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

type Db = import("better-sqlite3").Database;

/**
 * Stands in for the old flat `INSERT INTO projects (...) VALUES (...)` that fixtures wrote by hand: the project columns go to the project,
 * the rest to its primary instance. The returned statement's `lastInsertRowid` is the instance ID, which is what runtime code is keyed on.
 */
export function legacyProjectInsert(db: Db, sql: string) {
  const match = /INSERT INTO projects\s*\(([^)]*)\)\s*VALUES\s*\((.*)\)\s*$/is.exec(sql.trim());
  if (!match) throw new Error(`Not a projects insert: ${sql}`);
  const columns = match[1].split(",").map((column) => column.trim());
  const expressions = splitTopLevel(match[2]);
  return {
    run(...args: unknown[]) {
      const queue = [...args];
      const values = new Map<string, unknown>();
      columns.forEach((column, index) => {
        const expression = expressions[index];
        if (expression === "?") values.set(column, queue.shift());
        else if (/^'.*'$/s.test(expression)) values.set(column, expression.slice(1, -1).replace(/''/g, "'"));
        else if (/^null$/i.test(expression)) values.set(column, null);
        else values.set(column, Number(expression));
      });
      // A flat fixture carries the environment inside the classification; the instance model keeps it on the instance.
      const flatClassification = values.get("classification_json");
      if (typeof flatClassification === "string" && !values.has("environment")) {
        try {
          const parsed = JSON.parse(flatClassification) as { environment?: string | null };
          if (typeof parsed.environment === "string") { values.set("environment", parsed.environment); values.set("classification_json", JSON.stringify({ ...parsed, environment: null })); }
        } catch { /* leave an unreadable value as the fixture wrote it */ }
      }
      const pick = (project: boolean) => [...values].filter(([column]) => PROJECT_COLUMNS.has(column) === project);
      const insert = (table: string, entries: [string, unknown][]) => db.prepare(`INSERT INTO ${table} (${entries.map(([c]) => c).join(", ")}) VALUES (${entries.map(() => "?").join(", ")})`)
        .run(...entries.map(([, v]) => v));
      return db.transaction(() => {
        const projectEntries = pick(true);
        const projectId = Number(insert("projects", projectEntries).lastInsertRowid);
        const name = String(values.get("name") ?? "project");
        const instanceEntries: [string, unknown][] = [["project_id", projectId], ["name", "primary"], ["deploy_folder", "pending"], ["compose_name", "pending"], ...pick(false)];
        const instanceId = Number(insert("project_instances", instanceEntries).lastInsertRowid);
        const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project";
        db.prepare("UPDATE project_instances SET deploy_folder = ?, compose_name = ? WHERE id = ?").run(`${instanceId}-${slug}`, `${instanceId}-${slug}`, instanceId);
        db.prepare("UPDATE projects SET primary_instance_id = ? WHERE id = ?").run(instanceId, projectId);
        return { lastInsertRowid: instanceId, changes: 1 };
      }).immediate();
    },
  };
}

/** Runs a flat `UPDATE projects SET ...` fixture statement against the two tables that now hold those columns. */
export function legacyUpdate(db: Db, sql: string, ...args: unknown[]): void {
  const match = /^UPDATE projects SET (.*?)(?:\s+WHERE\s+(.*))?$/is.exec(sql.trim());
  if (!match) throw new Error(`Not a projects update: ${sql}`);
  const assignments = splitTopLevel(match[1]);
  const where = match[2]?.trim();
  if (where && !/^id\s*=\s*\?$/i.test(where)) throw new Error(`Unsupported WHERE in fixture update: ${where}`);
  const own = (project: boolean) => assignments.filter((item) => PROJECT_COLUMNS.has(/^\s*(\w+)/.exec(item)![1]) === project);
  const count = (items: string[]) => items.join(",").split("?").length - 1;
  const take = [...args];
  const plan = [false, true].map((project) => ({ project, items: own(project) }));
  const consumed = plan.map(() => [] as unknown[]);
  // Placeholders appear in the order the assignments were written, so hand each assignment its own.
  for (const item of assignments) {
    const owner = plan.findIndex((entry) => entry.items.includes(item));
    consumed[owner].push(...take.splice(0, count([item])));
  }
  const id = where ? take.shift() : undefined;
  for (const [index, entry] of plan.entries()) {
    if (entry.items.length === 0) continue;
    const table = entry.project ? "projects" : "project_instances";
    const scope = !where ? "" : entry.project ? " WHERE id = (SELECT project_id FROM project_instances WHERE id = ?)" : " WHERE id = ?";
    db.prepare(`UPDATE ${table} SET ${entry.items.join(", ")}${scope}`).run(...consumed[index], ...(where ? [id] : []));
  }
}

/** Reads flat project columns for one instance: project columns from its project, the rest from the instance. */
export function legacyRow<T = Record<string, unknown>>(db: Db, columns: string[], where = "i.id = ?", ...args: unknown[]): T | undefined {
  const select = columns.map((column) => column === "id" ? "i.id AS id" : PROJECT_COLUMNS.has(column) ? `p.${column} AS ${column}` : `i.${column} AS ${column}`).join(", ");
  return db.prepare(`SELECT ${select} FROM project_instances i JOIN projects p ON p.id = i.project_id WHERE ${where}`).get(...args) as T | undefined;
}
