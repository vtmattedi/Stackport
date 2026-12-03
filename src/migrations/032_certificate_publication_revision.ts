import type { Migration } from "./index";

const migration: Migration = {
  id: 32,
  name: "certificate_publication_revision",
  up(db) {
    const columns = db.prepare("PRAGMA table_info(project_certificates)").all() as { name: string }[];
    if (!columns.some(({ name }) => name === "revision")) db.exec("ALTER TABLE project_certificates ADD COLUMN revision INTEGER NOT NULL DEFAULT 0");
    if (!columns.some(({ name }) => name === "published_revision")) db.exec("ALTER TABLE project_certificates ADD COLUMN published_revision INTEGER");
  },
};

export default migration;
