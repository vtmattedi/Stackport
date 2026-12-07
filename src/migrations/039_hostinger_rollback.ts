import { randomUUID } from "node:crypto";
import type { Migration } from "./index";

const migration: Migration = {
  id: 39,
  name: "preserve Hostinger credentials across rollback",
  up(db) {
    // Upgrade databases that already ran the original 038 from the 1.7.3 branch.
    const settings = db.prepare(`SELECT h.token_enc, c.type, c.secret_enc
      FROM hostinger_settings h LEFT JOIN credentials c ON c.id = h.credential_id
      WHERE h.id = 1`).get() as { token_enc: string | null; type: string | null; secret_enc: string | null };
    const token = settings.token_enc ?? settings.secret_enc;
    if (token && (settings.type !== "hostinger" || token !== settings.secret_enc)) {
      const credential = db.prepare("INSERT INTO credentials (type, alias, secret_enc) VALUES ('hostinger', ?, ?)")
        .run(`hostinger-api-${randomUUID()}`, token);
      db.prepare("UPDATE hostinger_settings SET credential_id = ?, token_enc = ? WHERE id = 1")
        .run(credential.lastInsertRowid, token);
    }

    // Older code only writes token_enc. A revision change distinguishes its settings writes
    // from encryption-key rotation, which rewrites ciphertext without changing the token.
    db.exec(`CREATE TRIGGER IF NOT EXISTS hostinger_legacy_token_update
      AFTER UPDATE OF token_enc ON hostinger_settings
      WHEN NEW.revision <> OLD.revision
        AND NEW.token_enc IS NOT OLD.token_enc
        AND NEW.token_enc IS NOT (SELECT secret_enc FROM credentials WHERE id = NEW.credential_id AND type = 'hostinger')
      BEGIN
        INSERT INTO credentials (type, alias, secret_enc)
          SELECT 'hostinger', 'hostinger-rollback-' || lower(hex(randomblob(16))), NEW.token_enc
          WHERE NEW.token_enc IS NOT NULL;
        UPDATE hostinger_settings
          SET credential_id = CASE WHEN NEW.token_enc IS NULL THEN NULL ELSE last_insert_rowid() END
          WHERE id = NEW.id;
      END;`);
  },
};

export default migration;
