import fs from "fs";
import path from "path";
import type Database from "better-sqlite3";
import { logger } from "../shared/logger";
import m001 from "./001_deployment_rolled_back_at";
import m002 from "./002_deploy_health_gate";
import m003 from "./003_api_tokens";
import m004 from "./004_actions";
import m005 from "./005_host_metrics";
import m006 from "./006_web_push";
import m007 from "./007_push_outbox";
import m008 from "./008_compose_policy_enforced";
import m009 from "./009_volumes_managed";
import m010 from "./010_legacy_mount_sources";
import m011 from "./011_hardened_defaults";
import m012 from "./012_api_token_project_group";
import m013 from "./013_env_values_encrypted";
import m014 from "./014_network_groups";
import m015 from "./015_ingress_isolated";
import m016 from "./016_github_app";
import m017 from "./017_github_app_state_meta";
import m018 from "./018_managed_domains";
import m019 from "./019_hostname_dns";
import m020 from "./020_github_deploy_on";
import m021 from "./021_peers";
import m022 from "./022_peer_operations";
import m023 from "./023_project_moves";
import m024 from "./024_transfer_columns";
import m025 from "./025_full_backups";
import m026 from "./026_branch_deployments";
import m027 from "./027_oauth";
import m028 from "./028_project_env_removals";
import m029 from "./029_scheduled_backups";
import m030 from "./030_backup_provider_credentials";
import m031 from "./031_project_ingress";
import m032 from "./032_certificate_publication_revision";
import m033 from "./033_hostinger";
import m034 from "./034_project_classification";
import m035 from "./035_project_import_pending";
import m036 from "./036_project_memory_semantics";
import m037 from "./037_full_backup_cleanup";
import m038 from "./038_hostinger_vault_credential";
import m039 from "./039_hostinger_rollback";
import m040 from "./040_passkeys";
import m041 from "./041_project_backup_settings";
import m042 from "./042_project_backup_schedules";
import m043 from "./043_project_backup_snapshot_mode";
import m044 from "./044_project_compose_slug";
import m045 from "./045_project_deploy_folder";
import m046 from "./046_project_instances";
import m047 from "./047_health_failures";

/** A schema change that runs once, in order, recorded in `PRAGMA user_version`.
 *  `stackport rollback` runs the previous release's code on the migrated database,
 *  so a migration may only add: new tables, new nullable columns or columns with a
 *  DEFAULT, new indexes, backfills (tests/migrations.test.ts enforces this). */
export interface Migration {
  id: number;
  name: string;
  up: (db: Database.Database) => void;
  /** Set to false for a migration that rebuilds tables other tables point at. SQLite only lets foreign keys be switched off outside a
   *  transaction, so the runner does it around the migration and checks `foreign_key_check` is clean before it commits. */
  foreignKeys?: false;
  /** Copy the database file beside itself before this migration runs, when it returns true. For a migration older code cannot read, so
   *  there is a way back. */
  snapshot?: (db: Database.Database) => boolean;
}

/** Copies a file-backed database to `<file>.before-migration-<id>.bak` (once) with VACUUM INTO, which is consistent without stopping writers. */
function snapshotDatabase(db: Database.Database, migration: Migration): void {
  if (!db.name || db.name === ":memory:") return;
  const target = `${db.name}.before-migration-${migration.id}.bak`;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is the configured database file plus a fixed suffix.
  if (fs.existsSync(target)) return;
  db.prepare("VACUUM INTO ?").run(target);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the same snapshot path as above.
  fs.chmodSync(target, 0o600);
  logger.info({ id: migration.id, snapshot: path.basename(target) }, "database.migration.snapshot");
}

/** Ordered by id. Append only: never edit or reorder a migration that has shipped. */
export const MIGRATIONS: Migration[] = [m001, m002, m003, m004, m005, m006, m007, m008, m009, m010, m011, m012, m013, m014, m015, m016, m017, m018, m019, m020, m021, m022, m023, m024, m025, m026, m027, m028, m029, m030, m031, m032, m033, m034, m035, m036, m037, m038, m039, m040, m041, m042, m043, m044, m045, m046, m047];

export function schemaVersion(db: Database.Database): number {
  return db.pragma("user_version", { simple: true }) as number;
}

/** Runs every migration newer than the database's version. Each runs in its own
 *  IMMEDIATE transaction that re-reads the version first, so two processes starting
 *  at once (the app and the MCP or recovery CLI) can't both apply the same migration.
 *  A database newer than this code (after `stackport rollback`) is left alone: the
 *  additive-only rule means this code still runs on it. */
export function runMigrations(db: Database.Database, migrations: Migration[] = MIGRATIONS): void {
  const latest = migrations.reduce((max, m) => Math.max(max, m.id), 0);
  const current = schemaVersion(db);
  if (current > latest) {
    logger.warn({ schemaVersion: current, codeVersion: latest }, "database.schema-newer-than-code");
    return;
  }

  for (const migration of migrations) {
    if (schemaVersion(db) >= migration.id) continue;
    if (migration.snapshot?.(db)) snapshotDatabase(db, migration);
    const foreignKeys = db.pragma("foreign_keys", { simple: true }) as number;
    if (migration.foreignKeys === false) db.pragma("foreign_keys = OFF");
    try {
      db.transaction(() => {
        if (schemaVersion(db) >= migration.id) return;
        migration.up(db);
        db.pragma(`user_version = ${migration.id}`);
        logger.info({ id: migration.id, name: migration.name }, "database.migration.applied");
      }).immediate();
    } finally {
      if (migration.foreignKeys === false) db.pragma(`foreign_keys = ${foreignKeys ? "ON" : "OFF"}`);
    }
  }
}
