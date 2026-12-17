import type { Migration } from "./index";

const migration: Migration = {
  id: 42,
  name: "per-project backup schedules",
  up(db) {
    // A project's own schedule. No row means no schedule. The full and configuration schedules stay in backup_schedules.
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_backup_schedules (
        project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL DEFAULT 0,
        time_utc TEXT NOT NULL DEFAULT '04:00',
        weekday INTEGER,
        keep_count INTEGER NOT NULL DEFAULT 7,
        next_run INTEGER,
        updated_at TEXT NOT NULL
      );

      -- A run outlives its project, so a deleted project can still be restored from its last archive.
      CREATE TABLE IF NOT EXISTS project_backup_runs (
        id TEXT PRIMARY KEY,
        project_id INTEGER NOT NULL,
        project_name TEXT NOT NULL,
        scheduled_for INTEGER,
        created_at INTEGER NOT NULL,
        finished_at INTEGER,
        archive_state TEXT NOT NULL CHECK (archive_state IN ('queued', 'running', 'done', 'failed', 'missed', 'canceled')),
        archive_error TEXT,
        size INTEGER,
        sha256 TEXT,
        pruned_at INTEGER,
        upload_state TEXT NOT NULL CHECK (upload_state IN ('disabled', 'pending', 'uploading', 'retrying', 'done', 'failed')),
        upload_error TEXT,
        upload_attempts INTEGER NOT NULL DEFAULT 0,
        upload_retry_at INTEGER,
        uploaded_at INTEGER,
        remote_provider TEXT,
        remote_destination TEXT,
        remote_bucket TEXT,
        remote_prefix TEXT,
        remote_key TEXT,
        restore_state TEXT CHECK (restore_state IS NULL OR restore_state IN ('running', 'done', 'failed')),
        restore_error TEXT,
        restored_project_id INTEGER,
        restored_name TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS project_backup_one_archive ON project_backup_runs ((1)) WHERE archive_state IN ('queued', 'running');
      CREATE UNIQUE INDEX IF NOT EXISTS project_backup_one_upload ON project_backup_runs ((1)) WHERE upload_state = 'uploading';
      CREATE INDEX IF NOT EXISTS project_backup_runs_history ON project_backup_runs (project_id, created_at DESC);
    `);
    // A scheduled full run can now finish without a project that failed; the warning says which.
    const full = db.prepare("PRAGMA table_info(full_backups)").all() as { name: string }[];
    if (!full.some(({ name }) => name === "warning")) db.exec("ALTER TABLE full_backups ADD COLUMN warning TEXT");
    const runs = db.prepare("PRAGMA table_info(scheduled_backup_runs)").all() as { name: string }[];
    if (!runs.some(({ name }) => name === "archive_warning")) db.exec("ALTER TABLE scheduled_backup_runs ADD COLUMN archive_warning TEXT");
  },
};

export default migration;
