import type { Migration } from "./index";

const migration: Migration = {
  id: 34,
  name: "project classification",
  up(db) {
    const columns = db.prepare("PRAGMA table_info(projects)").all() as { name: string }[];
    if (!columns.some(({ name }) => name === "classification_json")) db.exec("ALTER TABLE projects ADD COLUMN classification_json TEXT");
  },
};

export default migration;
