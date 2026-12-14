import type { Migration } from "./index";

const migration: Migration = {
  id: 41,
  name: "domain-owned privileged raw proxy configuration",
  up(db) {
    db.exec("ALTER TABLE project_domains ADD COLUMN nginx_extra_config TEXT; ALTER TABLE project_domains ADD COLUMN nginx_extra_blocks TEXT");
    // No copying from projects: the owner of a legacy project-wide directive is
    // ambiguous. Keep the physical old columns solely for binary rollback.
  },
};

export default migration;
