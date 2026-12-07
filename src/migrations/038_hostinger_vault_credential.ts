import type { Migration } from "./index";

const migration: Migration = {
  id: 38,
  name: "move the Hostinger token to the credentials vault",
  up(db) {
    const columns = db.prepare("PRAGMA table_info(hostinger_settings)").all() as { name: string }[];
    if (!columns.some(({ name }) => name === "credential_id")) {
      db.exec("ALTER TABLE hostinger_settings ADD COLUMN credential_id INTEGER REFERENCES credentials(id) ON DELETE RESTRICT");
    }

    const legacy = db.prepare("SELECT token_enc FROM hostinger_settings WHERE id = 1 AND credential_id IS NULL")
      .get() as { token_enc: string | null } | undefined;
    if (!legacy?.token_enc) return;

    const aliasExists = db.prepare("SELECT 1 FROM credentials WHERE alias = ?");
    let alias = "hostinger-api";
    for (let suffix = 2; aliasExists.get(alias); suffix++) alias = `hostinger-api-${suffix}`;

    const credential = db.prepare("INSERT INTO credentials (type, alias, secret_enc) VALUES ('api_key', ?, ?)")
      .run(alias, legacy.token_enc);
    db.prepare("UPDATE hostinger_settings SET credential_id = ?, token_enc = NULL WHERE id = 1")
      .run(credential.lastInsertRowid);
  },
};

export default migration;
