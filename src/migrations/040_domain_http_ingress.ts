import type { Migration } from "./index";

const migration: Migration = {
  id: 40,
  name: "domain HTTP ingress policy",
  up(db) {
    db.exec("ALTER TABLE project_domains ADD COLUMN max_request_body_bytes INTEGER CHECK (max_request_body_bytes IS NULL OR (typeof(max_request_body_bytes) = 'integer' AND max_request_body_bytes BETWEEN 1 AND 1073741824))");
  },
};

export default migration;
