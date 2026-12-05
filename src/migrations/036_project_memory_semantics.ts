import type { Migration } from "./index";

const migration: Migration = {
  id: 36,
  name: "project memory denominators",
  up(db) {
    const columns = new Set((db.prepare("PRAGMA table_info(project_resource_samples)").all() as { name: string }[]).map(({ name }) => name));
    if (!columns.has("mem_host_percent")) db.exec("ALTER TABLE project_resource_samples ADD COLUMN mem_host_percent REAL");
    if (!columns.has("mem_configured_limit_mb")) db.exec("ALTER TABLE project_resource_samples ADD COLUMN mem_configured_limit_mb REAL");
    if (!columns.has("mem_configured_used_mb")) db.exec("ALTER TABLE project_resource_samples ADD COLUMN mem_configured_used_mb REAL");
    if (!columns.has("mem_limit_scope")) db.exec("ALTER TABLE project_resource_samples ADD COLUMN mem_limit_scope TEXT");
  },
};

export default migration;
