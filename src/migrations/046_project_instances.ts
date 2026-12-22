import type Database from "better-sqlite3";
import type { Migration } from "./index";

/**
 * Splits the flat `projects` table into Project 1:N Instance 1:N Deployment.
 *
 * Every legacy row becomes an instance that keeps its ID, so every runtime table keyed by it (env files, domains, certificates, TCP
 * exposures, deployment history, samples, action locks, backup settings) keeps pointing at the same runtime. A legacy root becomes a
 * project (same ID) with that instance as its permanent primary. A branch child becomes a secondary instance of its root's project.
 * The checkout folder and Compose project name of each instance are stored exactly as they were derived, so no container, volume or
 * route has to move.
 *
 * This migration removes and renames schema, which the additive-only rule of earlier migrations forbids: a release before this one
 * cannot read the result. `runMigrations` takes a snapshot of the database file first, and rollback to an older release is only
 * supported by restoring that snapshot before any new write.
 *
 * Plain SQLite rules apply: tables are rebuilt with foreign keys off (the runner does that), child tables are re-pointed by renaming
 * the old table first, and `foreign_key_check` must come back empty before the transaction commits.
 */

/** The same rule as projects/workspace.ts. Copied here because a migration must keep meaning what it meant when it was written. */
function slugify(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project";
}

export class InstanceMigrationPreflightError extends Error {
  constructor(readonly problems: string[]) {
    super(`Stackport cannot upgrade to the instance model until these projects are fixed (no secrets shown):\n- ${problems.join("\n- ")}`);
    this.name = "InstanceMigrationPreflightError";
  }
}

interface LegacyRow {
  id: number;
  name: string;
  branch_parent_id: number | null;
  branch_share_env: number;
  branch_comment: number;
  branch_comment_key: string | null;
  auto_deploy_branch: string | null;
  compose_slug: string | null;
  deploy_folder: string | null;
  classification_json: string | null;
  [column: string]: unknown;
}

/** Instance columns copied verbatim from the legacy row. */
const INSTANCE_COPIED = [
  "url", "internal_port", "health_check_url", "health_check_endpoint", "health_check_domain_id", "health_check_interval_s",
  "last_status", "last_response_ms", "last_checked_at", "domain", "use_ssl",
  "last_commit_sha", "last_commit_message", "last_commit_author", "last_commit_at",
  "deploy_trigger", "pending_deploy_sha", "github_checked_at", "github_check_error", "github_pending_ci_sha", "github_pending_ci_at",
  "github_deploy_on", "paused", "nginx_extra_config", "nginx_extra_blocks", "compose_file", "available_compose_files",
  "deploy_health_grace_s", "auto_rollback_unhealthy", "health_incident_key", "health_probe_started_at_ms",
  "volumes_managed", "network_group", "ingress_isolated", "certificate_restore_suggestions", "created_at", "updated_at",
] as const;

/** Project columns a root supplies. Children must match the root on the source and policy ones (checked in the preflight). */
const PROJECT_COPIED = [
  "source_type", "github_repo", "github_repository_id", "github_installation_id", "github_auth_mode", "credential_id", "github_credential_id",
  "group_name", "favorite", "import_pending", "compose_policy_enforced", "hardened_defaults", "branches_json", "branches_fetched_at",
  "hook_public_id", "hook_secret_enc", "github_hook_id", "hook_status", "hook_last_delivery_at", "created_at", "updated_at",
] as const;

/** Fields a child had to share with its root. A difference means someone edited a child directly, so the upgrade stops instead of choosing. */
const MUST_MATCH_ROOT = [
  "source_type", "github_repo", "github_repository_id", "github_installation_id", "github_auth_mode", "credential_id", "github_credential_id",
  "group_name", "compose_policy_enforced", "hardened_defaults",
] as const;

function parseClassification(json: string | null): { purpose: string | null; environment: string | null; tags: string[] } | null {
  if (!json) return null;
  try {
    const value = JSON.parse(json) as { purpose?: unknown; environment?: unknown; tags?: unknown };
    return {
      purpose: typeof value.purpose === "string" ? value.purpose : null,
      environment: typeof value.environment === "string" ? value.environment : null,
      tags: Array.isArray(value.tags) ? value.tags.filter((tag): tag is string => typeof tag === "string") : [],
    };
  } catch {
    return null;
  }
}

function encodeProjectClassification(purpose: string | null, tags: string[]): string | null {
  return purpose || tags.length ? JSON.stringify({ purpose, environment: null, tags }) : null;
}

export function preflightInstanceMigration(rows: LegacyRow[]): string[] {
  const problems: string[] = [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const names = new Map<string, number>();
  const folders = new Map<string, number>();
  for (const row of rows) {
    const parent = row.branch_parent_id == null ? null : byId.get(row.branch_parent_id);
    if (row.branch_parent_id != null && !parent) problems.push(`project ${row.id}: its branch parent ${row.branch_parent_id} does not exist`);
    if (parent?.branch_parent_id != null) problems.push(`project ${row.id}: nested branch deployment (its parent ${parent.id} is itself a branch deployment)`);
    if (row.branch_parent_id === row.id) problems.push(`project ${row.id}: is its own branch parent`);
    if (row.branch_share_env === 1 && row.branch_parent_id == null) problems.push(`project ${row.id}: shares env files but has no parent`);
    const composeName = `${row.id}-${row.compose_slug || slugify(row.name)}`;
    const folder = row.deploy_folder || composeName;
    const sameName = names.get(composeName);
    if (sameName !== undefined) problems.push(`projects ${sameName} and ${row.id}: the same Compose project name`);
    names.set(composeName, row.id);
    const sameFolder = folders.get(folder);
    if (sameFolder !== undefined) problems.push(`projects ${sameFolder} and ${row.id}: the same deploy folder`);
    folders.set(folder, row.id);
    if (!parent || parent.branch_parent_id != null) continue;
    // eslint-disable-next-line security/detect-object-injection -- the keys come from the constant MUST_MATCH_ROOT list.
    const different: string[] = MUST_MATCH_ROOT.filter((column) => (row[column] ?? null) !== (parent[column] ?? null));
    const own = parseClassification(row.classification_json);
    const inherited = parseClassification(parent.classification_json);
    if ((own?.purpose ?? null) !== (inherited?.purpose ?? null) || (own?.tags ?? []).join("\n") !== (inherited?.tags ?? []).join("\n")) different.push("classification");
    if (different.length) problems.push(`project ${row.id} differs from its parent ${parent.id} in ${different.join(", ")}; make them match or detach the branch deployment`);
  }
  return problems;
}

function columnNames(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name);
}

const INSTANCE_DDL = `
  CREATE TABLE project_instances_next (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    environment TEXT,
    desired_branch TEXT,
    deploy_folder TEXT NOT NULL UNIQUE,
    compose_name TEXT NOT NULL UNIQUE,
    compose_file TEXT,
    available_compose_files TEXT,
    deploy_trigger TEXT NOT NULL DEFAULT 'poller',
    github_deploy_on TEXT,
    paused INTEGER NOT NULL DEFAULT 0,
    env_mode TEXT NOT NULL DEFAULT 'independent' CHECK (env_mode IN ('independent', 'shared_primary')),
    comment_on_pull_request INTEGER NOT NULL DEFAULT 0,
    comment_key TEXT,
    url TEXT,
    internal_port INTEGER,
    health_check_url TEXT,
    health_check_endpoint TEXT,
    health_check_domain_id INTEGER,
    health_check_interval_s INTEGER NOT NULL DEFAULT 0,
    deploy_health_grace_s INTEGER NOT NULL DEFAULT 60,
    auto_rollback_unhealthy INTEGER NOT NULL DEFAULT 0,
    health_incident_key TEXT,
    health_probe_started_at_ms INTEGER NOT NULL DEFAULT 0,
    last_status TEXT NOT NULL DEFAULT 'unknown',
    last_response_ms INTEGER,
    last_checked_at TEXT,
    domain TEXT,
    use_ssl INTEGER NOT NULL DEFAULT 0,
    last_commit_sha TEXT,
    last_commit_message TEXT,
    last_commit_author TEXT,
    last_commit_at TEXT,
    pending_deploy_sha TEXT,
    github_checked_at TEXT,
    github_check_error TEXT,
    github_pending_ci_sha TEXT,
    github_pending_ci_at TEXT,
    nginx_extra_config TEXT,
    nginx_extra_blocks TEXT,
    volumes_managed INTEGER NOT NULL DEFAULT 1,
    network_group TEXT,
    ingress_isolated INTEGER NOT NULL DEFAULT 0,
    certificate_restore_suggestions TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`;

const PROJECT_DDL = `
  CREATE TABLE projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    source_type TEXT NOT NULL DEFAULT 'github',
    github_repo TEXT,
    github_repository_id INTEGER,
    github_installation_id INTEGER,
    github_auth_mode TEXT,
    credential_id INTEGER REFERENCES credentials(id) ON DELETE SET NULL,
    github_credential_id INTEGER REFERENCES credentials(id) ON DELETE SET NULL,
    group_name TEXT,
    classification_json TEXT,
    favorite INTEGER NOT NULL DEFAULT 0,
    import_pending INTEGER NOT NULL DEFAULT 0,
    primary_instance_id INTEGER REFERENCES project_instances(id),
    compose_policy_enforced INTEGER NOT NULL DEFAULT 1,
    hardened_defaults INTEGER NOT NULL DEFAULT 1,
    branches_json TEXT,
    branches_fetched_at TEXT,
    hook_public_id TEXT,
    hook_secret_enc TEXT,
    github_hook_id INTEGER,
    hook_status TEXT,
    hook_last_delivery_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`;

/** Runtime tables whose rows belong to one instance. Their `project_id` was the legacy project ID, which is now the instance ID. */
const RUNTIME_TABLES_RENAMED_COLUMN = [
  "actions", "hook_deliveries", "legacy_mount_sources", "network_group_services", "project_backup_copy_modes", "project_backup_runs",
  "project_backup_schedules", "project_backup_settings", "project_certificates", "project_deployments", "project_deploys", "project_domains",
  "project_env_files", "project_env_removals", "project_folder_size_samples", "project_resource_samples", "push_events", "tcp_exposures",
];

/** Installs the constraints that make "exactly one permanent primary per project" a database rule, not only a code habit. */
export function createInstanceInvariants(db: Database.Database): void {
  db.exec(`
    CREATE UNIQUE INDEX idx_projects_hook_public_id ON projects (hook_public_id);
    CREATE UNIQUE INDEX idx_projects_primary_instance ON projects (primary_instance_id) WHERE primary_instance_id IS NOT NULL;
    CREATE UNIQUE INDEX idx_project_instances_name ON project_instances (project_id, name COLLATE NOCASE);
    CREATE INDEX idx_project_instances_project ON project_instances (project_id);

    CREATE TRIGGER project_primary_instance_owned_insert BEFORE INSERT ON projects
      WHEN NEW.primary_instance_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM project_instances WHERE id = NEW.primary_instance_id AND project_id = NEW.id)
      BEGIN SELECT RAISE(ABORT, 'A project''s primary instance must belong to it'); END;
    CREATE TRIGGER project_primary_instance_owned_update BEFORE UPDATE OF primary_instance_id ON projects
      WHEN NEW.primary_instance_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM project_instances WHERE id = NEW.primary_instance_id AND project_id = NEW.id AND env_mode = 'independent')
      BEGIN SELECT RAISE(ABORT, 'A project''s primary instance must belong to it and own its env files'); END;
    CREATE TRIGGER project_primary_instance_permanent BEFORE UPDATE OF primary_instance_id ON projects
      WHEN OLD.primary_instance_id IS NOT NULL AND NEW.primary_instance_id IS NOT OLD.primary_instance_id
      BEGIN SELECT RAISE(ABORT, 'A project''s primary instance is permanent'); END;
    -- Deleting a project removes its instances through the foreign key. The marker lets that cascade through while a direct delete of a primary is refused.
    CREATE TABLE project_deletions (project_id INTEGER PRIMARY KEY);
    CREATE TRIGGER project_deletion_begin BEFORE DELETE ON projects
      BEGIN INSERT OR IGNORE INTO project_deletions (project_id) VALUES (OLD.id); END;
    CREATE TRIGGER project_deletion_end AFTER DELETE ON projects
      BEGIN DELETE FROM project_deletions WHERE project_id = OLD.id; END;
    CREATE TRIGGER project_instance_primary_not_deletable BEFORE DELETE ON project_instances
      WHEN EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id AND primary_instance_id = OLD.id)
        AND NOT EXISTS (SELECT 1 FROM project_deletions WHERE project_id = OLD.project_id)
      BEGIN SELECT RAISE(ABORT, 'The primary instance is deleted with its project'); END;
    CREATE TRIGGER project_instance_project_fixed BEFORE UPDATE OF project_id ON project_instances
      WHEN NEW.project_id <> OLD.project_id
      BEGIN SELECT RAISE(ABORT, 'An instance cannot move to another project'); END;
    CREATE TRIGGER project_instance_shared_env_secondary_only BEFORE UPDATE OF env_mode ON project_instances
      WHEN NEW.env_mode = 'shared_primary' AND EXISTS (SELECT 1 FROM projects WHERE id = NEW.project_id AND primary_instance_id = NEW.id)
      BEGIN SELECT RAISE(ABORT, 'The primary instance owns its env files'); END;

    CREATE TRIGGER tcp_proxy_boundary_change BEFORE UPDATE OF ingress_isolated, network_group ON project_instances
      WHEN (NEW.ingress_isolated = 0 OR COALESCE(NEW.network_group, '') <> '' OR (SELECT compose_policy_enforced FROM projects WHERE id = NEW.project_id) = 0) AND EXISTS (
        SELECT 1 FROM tcp_exposures WHERE instance_id = NEW.id AND
        (proxy_protocol <> 'off' OR pending_spec IS NOT NULL AND json_extract(pending_spec, '$.proxyProtocol') <> 'off')
      ) BEGIN SELECT RAISE(ABORT, 'Remove PROXY protocol exposures before changing their network boundary'); END;
    CREATE TRIGGER tcp_proxy_policy_change BEFORE UPDATE OF compose_policy_enforced ON projects
      WHEN NEW.compose_policy_enforced = 0 AND EXISTS (
        SELECT 1 FROM tcp_exposures e JOIN project_instances i ON i.id = e.instance_id WHERE i.project_id = NEW.id AND
        (e.proxy_protocol <> 'off' OR e.pending_spec IS NOT NULL AND json_extract(e.pending_spec, '$.proxyProtocol') <> 'off')
      ) BEGIN SELECT RAISE(ABORT, 'Remove PROXY protocol exposures before changing their network boundary'); END;
    CREATE TRIGGER tcp_proxy_project_change BEFORE UPDATE OF proxy_protocol, pending_spec ON tcp_exposures
      WHEN (NEW.proxy_protocol <> 'off' OR NEW.pending_spec IS NOT NULL AND json_extract(NEW.pending_spec, '$.proxyProtocol') <> 'off') AND NOT EXISTS (
        SELECT 1 FROM project_instances i JOIN projects p ON p.id = i.project_id
        WHERE i.id = NEW.instance_id AND i.ingress_isolated = 1 AND p.compose_policy_enforced = 1 AND COALESCE(i.network_group, '') = ''
      ) BEGIN SELECT RAISE(ABORT, 'PROXY requires isolated ingress, Compose policy, and no network group'); END;
    CREATE TRIGGER tcp_proxy_project_insert BEFORE INSERT ON tcp_exposures
      WHEN NEW.proxy_protocol <> 'off' AND NOT EXISTS (
        SELECT 1 FROM project_instances i JOIN projects p ON p.id = i.project_id
        WHERE i.id = NEW.instance_id AND i.ingress_isolated = 1 AND p.compose_policy_enforced = 1 AND COALESCE(i.network_group, '') = ''
      ) BEGIN SELECT RAISE(ABORT, 'PROXY requires isolated ingress, Compose policy, and no network group'); END;
  `);
}

/** The new shape: projects point at their primary instance. */
function isMigrated(db: Database.Database): boolean {
  return columnNames(db, "projects").includes("primary_instance_id");
}

const migration: Migration = {
  id: 46,
  name: "projects own instances",
  foreignKeys: false,
  snapshot: (db) => !isMigrated(db) && !!db.prepare("SELECT 1 FROM projects LIMIT 1").get(),
  up(db) {
    // Running it again on a database that already has instances is a no-op, so a resumed or repeated run never touches migrated data.
    if (isMigrated(db)) return;
    const rows = db.prepare("SELECT * FROM projects ORDER BY id").all() as LegacyRow[];
    const problems = preflightInstanceMigration(rows);
    if (problems.length) throw new InstanceMigrationPreflightError(problems);
    const legacySequence = (db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'projects'").get() as { seq: number } | undefined)?.seq ?? 0;

    db.exec(`
      DROP TRIGGER IF EXISTS tcp_proxy_boundary_change;
      DROP TRIGGER IF EXISTS tcp_proxy_project_change;
      DROP TRIGGER IF EXISTS tcp_proxy_project_insert;
      DROP INDEX IF EXISTS idx_projects_hook_public_id;
      DROP INDEX IF EXISTS idx_project_branch_deployments;
      ALTER TABLE projects RENAME TO project_instances;
    `);
    db.exec(PROJECT_DDL);
    db.exec(INSTANCE_DDL);

    const byId = new Map(rows.map((row) => [row.id, row]));
    const insertProject = db.prepare(`INSERT INTO projects (id, name, classification_json, ${PROJECT_COPIED.join(", ")}) VALUES (@id, @name, @classification_json, ${PROJECT_COPIED.map((c) => `@${c}`).join(", ")})`);
    const insertInstance = db.prepare(`INSERT INTO project_instances_next (id, project_id, name, environment, desired_branch, deploy_folder, compose_name, env_mode, comment_on_pull_request, comment_key, ${INSTANCE_COPIED.join(", ")})
      VALUES (@id, @project_id, @name, @environment, @desired_branch, @deploy_folder, @compose_name, @env_mode, @comment_on_pull_request, @comment_key, ${INSTANCE_COPIED.map((c) => `@${c}`).join(", ")})`);
    const setPrimary = db.prepare("UPDATE projects SET primary_instance_id = ? WHERE id = ?");

    const usedNames = new Set<string>();
    const instanceName = (row: LegacyRow): string => {
      const wanted = row.auto_deploy_branch?.trim() || (row.branch_parent_id == null ? "primary" : `instance-${row.id}`);
      let name = wanted;
      if (usedNames.has(`${row.branch_parent_id ?? row.id}\n${name.toLowerCase()}`)) name = `${wanted}-${row.id}`;
      usedNames.add(`${row.branch_parent_id ?? row.id}\n${name.toLowerCase()}`);
      return name;
    };

    // Roots first so each project exists before its instances; the primary is set once its instance row exists.
    for (const row of rows.filter((candidate) => candidate.branch_parent_id == null)) {
      const classification = parseClassification(row.classification_json);
      insertProject.run({ ...pick(row, PROJECT_COPIED), id: row.id, name: row.name, classification_json: encodeProjectClassification(classification?.purpose ?? null, classification?.tags ?? []) });
    }
    for (const row of [...rows].sort((a, b) => Number(a.branch_parent_id != null) - Number(b.branch_parent_id != null) || a.id - b.id)) {
      const root = row.branch_parent_id == null ? row : byId.get(row.branch_parent_id)!;
      const composeName = `${row.id}-${row.compose_slug || slugify(row.name)}`;
      insertInstance.run({
        ...pick(row, INSTANCE_COPIED),
        id: row.id,
        project_id: root.id,
        name: instanceName(row),
        environment: parseClassification(row.classification_json)?.environment ?? null,
        desired_branch: row.auto_deploy_branch,
        deploy_folder: row.deploy_folder || composeName,
        compose_name: composeName,
        env_mode: row.branch_parent_id != null && row.branch_share_env === 1 ? "shared_primary" : "independent",
        comment_on_pull_request: row.branch_comment ? 1 : 0,
        comment_key: row.branch_comment_key,
      });
      if (row.branch_parent_id == null) setPrimary.run(row.id, row.id);
    }

    const instanceSequence = Math.max(legacySequence, ...rows.map((row) => row.id));
    db.exec("DROP TABLE project_instances");
    db.pragma("legacy_alter_table = ON");
    try { db.exec("ALTER TABLE project_instances_next RENAME TO project_instances"); }
    finally { db.pragma("legacy_alter_table = OFF"); }
    db.prepare("INSERT INTO sqlite_sequence (name, seq) SELECT 'project_instances', ? WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'project_instances')").run(instanceSequence);
    db.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'project_instances'").run(instanceSequence);
    // New project IDs stay clear of every legacy ID, so no ID means two things across the two namespaces.
    db.prepare("INSERT INTO sqlite_sequence (name, seq) SELECT 'projects', ? WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'projects')").run(instanceSequence);
    db.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'projects'").run(instanceSequence);

    db.exec("ALTER TABLE project_deployments RENAME TO instance_deployments; ALTER TABLE project_deploys RENAME TO instance_deploys;");
    for (const table of RUNTIME_TABLES_RENAMED_COLUMN.map((name) => (name === "project_deployments" ? "instance_deployments" : name === "project_deploys" ? "instance_deploys" : name))) {
      if (columnNames(db, table).includes("project_id")) db.exec(`ALTER TABLE ${table} RENAME COLUMN project_id TO instance_id`);
    }
    // The webhook belongs to the project, so its deliveries do too. The instance column keeps the primary the delivery was attributed to.
    db.exec(`
      ALTER TABLE hook_deliveries ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE;
      UPDATE hook_deliveries SET project_id = (SELECT project_id FROM project_instances WHERE id = hook_deliveries.instance_id);
      DROP INDEX IF EXISTS idx_hook_deliveries_project;
      CREATE INDEX idx_hook_deliveries_instance ON hook_deliveries (instance_id, received_at);
      CREATE INDEX idx_hook_deliveries_project ON hook_deliveries (project_id, received_at);
    `);
    createInstanceInvariants(db);

    const orphanPrimaries = db.prepare("SELECT id FROM projects WHERE primary_instance_id IS NULL").all();
    if (orphanPrimaries.length) throw new Error(`Instance migration left ${orphanPrimaries.length} project(s) without a primary instance`);
    const violations = db.pragma("foreign_key_check") as unknown[];
    if (violations.length) throw new Error(`Instance migration broke ${violations.length} foreign key reference(s)`);
    const lost = (db.prepare("SELECT COUNT(*) AS n FROM project_instances").get() as { n: number }).n;
    if (lost !== rows.length) throw new Error(`Instance migration copied ${lost} of ${rows.length} projects`);
  },
};

function pick(row: LegacyRow, columns: readonly string[]): Record<string, unknown> {
  // eslint-disable-next-line security/detect-object-injection -- column names come from the fixed lists above.
  return Object.fromEntries(columns.map((column) => [column, row[column] ?? null]));
}

export default migration;
