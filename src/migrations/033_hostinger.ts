import type { Migration } from "./index";

const migration: Migration = {
  id: 33,
  name: "hostinger integration and DNS zones",
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS hostinger_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        token_enc TEXT,
        enabled INTEGER NOT NULL DEFAULT 0,
        vps_id INTEGER,
        usage_json TEXT,
        usage_error TEXT,
        revision INTEGER NOT NULL DEFAULT 0
      );
      INSERT OR IGNORE INTO hostinger_settings (id) VALUES (1);
      CREATE TABLE IF NOT EXISTS dns_zones (
        domain_id INTEGER PRIMARY KEY REFERENCES managed_domains(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS hostinger_quota_alerts (
        vps_id INTEGER NOT NULL,
        period TEXT NOT NULL,
        threshold INTEGER NOT NULL,
        PRIMARY KEY (vps_id, period, threshold)
      );
    `);
  },
};

export default migration;
