import type { Migration } from "./index";

const migration: Migration = {
  id: 31,
  name: "project_ingress",
  up(db) {
    const exposureColumns = db.prepare("PRAGMA table_info(tcp_exposures)").all() as { name: string }[];
    const projectColumns = db.prepare("PRAGMA table_info(projects)").all() as { name: string }[];
    if (!exposureColumns.some(({ name }) => name === "proxy_protocol")) db.exec("ALTER TABLE tcp_exposures ADD COLUMN proxy_protocol TEXT NOT NULL DEFAULT 'off' CHECK (proxy_protocol IN ('off', 'v1', 'v2'))");
    if (!exposureColumns.some(({ name }) => name === "proxy_address")) db.exec("ALTER TABLE tcp_exposures ADD COLUMN proxy_address TEXT");
    if (!exposureColumns.some(({ name }) => name === "pending_spec")) db.exec("ALTER TABLE tcp_exposures ADD COLUMN pending_spec TEXT");
    if (!projectColumns.some(({ name }) => name === "certificate_restore_suggestions")) db.exec("ALTER TABLE projects ADD COLUMN certificate_restore_suggestions TEXT NOT NULL DEFAULT '[]'");
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tcp_proxy_address ON tcp_exposures(proxy_address);
      CREATE TRIGGER IF NOT EXISTS tcp_proxy_project_insert BEFORE INSERT ON tcp_exposures
        WHEN NEW.proxy_protocol <> 'off' AND NOT EXISTS (
          SELECT 1 FROM projects WHERE id = NEW.project_id AND ingress_isolated = 1 AND compose_policy_enforced = 1 AND COALESCE(network_group, '') = ''
        ) BEGIN SELECT RAISE(ABORT, 'PROXY requires isolated ingress, Compose policy, and no network group'); END;
      CREATE TRIGGER IF NOT EXISTS tcp_proxy_project_change BEFORE UPDATE OF proxy_protocol, pending_spec ON tcp_exposures
        WHEN (NEW.proxy_protocol <> 'off' OR NEW.pending_spec IS NOT NULL AND json_extract(NEW.pending_spec, '$.proxyProtocol') <> 'off') AND NOT EXISTS (
          SELECT 1 FROM projects WHERE id = NEW.project_id AND ingress_isolated = 1 AND compose_policy_enforced = 1 AND COALESCE(network_group, '') = ''
        ) BEGIN SELECT RAISE(ABORT, 'PROXY requires isolated ingress, Compose policy, and no network group'); END;
      CREATE TRIGGER IF NOT EXISTS tcp_proxy_boundary_change BEFORE UPDATE OF ingress_isolated, compose_policy_enforced, network_group ON projects
        WHEN (NEW.ingress_isolated = 0 OR NEW.compose_policy_enforced = 0 OR COALESCE(NEW.network_group, '') <> '') AND EXISTS (
          SELECT 1 FROM tcp_exposures WHERE project_id = NEW.id AND
          (proxy_protocol <> 'off' OR pending_spec IS NOT NULL AND json_extract(pending_spec, '$.proxyProtocol') <> 'off')
        ) BEGIN SELECT RAISE(ABORT, 'Remove PROXY protocol exposures before changing their network boundary'); END;
      CREATE TABLE IF NOT EXISTS project_certificates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        hostname TEXT NOT NULL COLLATE NOCASE UNIQUE,
        lineage TEXT NOT NULL UNIQUE,
        consumers TEXT NOT NULL,
        removing INTEGER NOT NULL DEFAULT 0,
        fingerprint TEXT,
        expires_at TEXT,
        issued_fingerprint TEXT,
        last_issue_attempt INTEGER,
        issue_error TEXT,
        delivery_error TEXT
      );
      CREATE TRIGGER IF NOT EXISTS project_certificate_route_insert BEFORE INSERT ON project_domains
        WHEN EXISTS (SELECT 1 FROM project_certificates WHERE hostname = lower(NEW.domain) AND project_id <> NEW.project_id)
        BEGIN SELECT RAISE(ABORT, 'Hostname belongs to another project certificate'); END;
      CREATE TRIGGER IF NOT EXISTS project_certificate_route_update BEFORE UPDATE OF domain, project_id ON project_domains
        WHEN EXISTS (SELECT 1 FROM project_certificates WHERE hostname = lower(NEW.domain) AND project_id <> NEW.project_id)
        BEGIN SELECT RAISE(ABORT, 'Hostname belongs to another project certificate'); END;
    `);
  },
};

export default migration;
