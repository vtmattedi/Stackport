import type { Migration } from "./index";

const migration: Migration = {
  id: 35,
  name: "unfinished project imports",
  up(db) {
    const columns = db.prepare("PRAGMA table_info(projects)").all() as { name: string }[];
    if (!columns.some(({ name }) => name === "import_pending")) db.exec("ALTER TABLE projects ADD COLUMN import_pending INTEGER NOT NULL DEFAULT 0");
  },
};

export default migration;
