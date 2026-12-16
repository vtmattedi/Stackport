import type { Migration } from "./index";

const migration: Migration = {
  id: 40,
  name: "administrator passkeys",
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS admin_passkeys (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        credential_id TEXT NOT NULL UNIQUE,
        username TEXT NOT NULL,
        rp_id TEXT NOT NULL,
        user_handle TEXT NOT NULL,
        name TEXT NOT NULL,
        public_key BLOB NOT NULL,
        counter INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        last_used_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_admin_passkeys_owner ON admin_passkeys (username, rp_id);

      CREATE TABLE IF NOT EXISTS passkey_challenges (
        challenge TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        origin TEXT NOT NULL,
        rp_id TEXT NOT NULL,
        session_id TEXT REFERENCES auth_tokens(id) ON DELETE CASCADE,
        name TEXT,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_passkey_challenges_expiry ON passkey_challenges (expires_at);
      CREATE INDEX IF NOT EXISTS idx_passkey_challenges_session ON passkey_challenges (session_id);

      -- A recovery must revoke passkeys even while running an older release after rollback.
      CREATE TRIGGER IF NOT EXISTS passkeys_after_admin_recovery
      AFTER UPDATE OF consumed_at ON setup_credentials
      WHEN NEW.kind = 'recovery' AND OLD.consumed_at IS NULL AND NEW.consumed_at IS NOT NULL
      BEGIN
        DELETE FROM admin_passkeys;
        DELETE FROM passkey_challenges;
        DELETE FROM app_meta WHERE key = 'passkey_user_handle';
      END;
    `);
  },
};

export default migration;
