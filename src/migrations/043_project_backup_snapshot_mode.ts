import type { Migration } from "./index";

const migration: Migration = {
  id: 43,
  name: "snapshot backup copy mode",
  up(db) {
    // SQLite cannot widen project_backup_settings' CHECK in place, and migrations only add, so the copy modes move to a table that also allows 'snapshot'
    // (the default for projects without a row). The old table keeps its rows for a rolled-back release, which still reads it.
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_backup_copy_modes (
        project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        copy_mode TEXT NOT NULL DEFAULT 'snapshot' CHECK (copy_mode IN ('snapshot', 'dump', 'live', 'verified', 'stop')),
        dump_service TEXT,
        dump_command TEXT,
        updated_at TEXT NOT NULL
      );
      INSERT OR IGNORE INTO project_backup_copy_modes (project_id, copy_mode, dump_service, dump_command, updated_at)
        SELECT project_id, copy_mode, dump_service, dump_command, updated_at FROM project_backup_settings;
    `);
  },
};

export default migration;
