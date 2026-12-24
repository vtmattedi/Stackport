import type { Migration } from "./index";

const migration: Migration = {
  id: 47,
  name: "count health check failures in a row",
  up(db) {
    const columns = db.prepare("PRAGMA table_info(project_instances)").all() as { name: string }[];
    if (columns.some((column) => column.name === "health_failures")) return;
    db.exec("ALTER TABLE project_instances ADD COLUMN health_failures INTEGER NOT NULL DEFAULT 0");
    // Until now one failure was enough to raise the alert, so a project that is failing already has its incident: it must not get a second one.
    db.exec("UPDATE project_instances SET health_failures = 2 WHERE last_status = 'down'");
  },
};

export default migration;
