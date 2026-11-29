import type { Migration } from "./index";

const migration: Migration = {
  id: 29,
  name: "scheduled_backups",
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS scheduled_backup_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        passphrase_enc TEXT,
        b2_region TEXT,
        b2_bucket TEXT,
        b2_prefix TEXT,
        b2_key_id TEXT,
        b2_key_enc TEXT
      );
      INSERT OR IGNORE INTO scheduled_backup_settings (id) VALUES (1);

      CREATE TABLE IF NOT EXISTS backup_schedules (
        scope TEXT PRIMARY KEY CHECK (scope IN ('configuration', 'full')),
        enabled INTEGER NOT NULL DEFAULT 0,
        time_utc TEXT NOT NULL,
        weekday INTEGER,
        keep_count INTEGER NOT NULL,
        window_minutes INTEGER,
        next_run INTEGER
      );
      INSERT OR IGNORE INTO backup_schedules (scope, time_utc, keep_count) VALUES ('configuration', '02:00', 7);
      INSERT OR IGNORE INTO backup_schedules (scope, time_utc, weekday, keep_count, window_minutes) VALUES ('full', '03:00', 0, 3, 120);

      CREATE TABLE IF NOT EXISTS scheduled_backup_runs (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL CHECK (scope IN ('configuration', 'full')),
        scheduled_for INTEGER,
        window_ends_at INTEGER,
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
        remote_region TEXT,
        remote_bucket TEXT,
        remote_prefix TEXT,
        remote_key TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS scheduled_backup_one_archive ON scheduled_backup_runs ((1)) WHERE archive_state IN ('queued', 'running');
      CREATE UNIQUE INDEX IF NOT EXISTS scheduled_backup_one_upload ON scheduled_backup_runs ((1)) WHERE upload_state = 'uploading';
      CREATE INDEX IF NOT EXISTS scheduled_backup_runs_history ON scheduled_backup_runs (created_at DESC);
    `);
    const existing = db.prepare("PRAGMA table_info(full_backups)").all() as { name: string }[];
    if (!existing.some(({ name }) => name === "scheduled")) {
      db.exec("ALTER TABLE full_backups ADD COLUMN scheduled INTEGER NOT NULL DEFAULT 0");
    }
  },
};

export default migration;
