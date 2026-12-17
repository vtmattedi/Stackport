import type { Migration } from "./index";

const migration: Migration = {
  id: 41,
  name: "per-project backup copy mode",
  up(db) {
    // One row per project that chose something other than the default. No row means "verified", so older code that never writes here keeps working.
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_backup_settings (
        project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        copy_mode TEXT NOT NULL DEFAULT 'verified' CHECK (copy_mode IN ('verified', 'live', 'stop', 'dump')),
        dump_service TEXT,
        dump_command TEXT,
        updated_at TEXT NOT NULL
      );
    `);
  },
};

export default migration;
