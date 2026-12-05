import type { Migration } from "./index";

const migration: Migration = {
  id: 37,
  name: "full backup cleanup",
  up(db) {
    const columns = db.prepare("PRAGMA table_info(full_backups)").all() as { name: string }[];
    if (columns.some(({ name }) => name === "cleanup_pending")) return;
    db.exec(`
      ALTER TABLE full_backups ADD COLUMN cleanup_pending INTEGER NOT NULL DEFAULT 0;
      UPDATE full_backups SET cleanup_pending = 1;
    `);
  },
};

export default migration;
