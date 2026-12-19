import type { Migration } from "./index";

const migration: Migration = {
  id: 43,
  name: "snapshot backup copy mode",
  up(db) {
    // SQLite cannot change a CHECK constraint in place, so the table is copied into one that also allows 'snapshot' (the new default for projects without a
    // row). The columns are the same, so a rolled-back release still reads and writes it; it reads 'snapshot' as its own default.
    db.exec(`
      CREATE TABLE project_backup_settings_next (
        project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        copy_mode TEXT NOT NULL DEFAULT 'snapshot' CHECK (copy_mode IN ('snapshot', 'dump', 'live', 'verified', 'stop')),
        dump_service TEXT,
        dump_command TEXT,
        updated_at TEXT NOT NULL
      );
      INSERT INTO project_backup_settings_next (project_id, copy_mode, dump_service, dump_command, updated_at)
        SELECT project_id, copy_mode, dump_service, dump_command, updated_at FROM project_backup_settings;
      DROP TABLE project_backup_settings;
      ALTER TABLE project_backup_settings_next RENAME TO project_backup_settings;
    `);
  },
};

export default migration;
