import type { Migration } from "./index";
import { adoptLegacyBackupStorage } from "../modules/backup/legacyStorage";

const migration: Migration = {
  id: 30,
  name: "backup_provider_credentials",
  up(db) {
    const settings = db.prepare("PRAGMA table_info(scheduled_backup_settings)").all() as { name: string }[];
    const runs = db.prepare("PRAGMA table_info(scheduled_backup_runs)").all() as { name: string }[];
    if (!settings.some(({ name }) => name === "b2_credential_id")) db.exec("ALTER TABLE scheduled_backup_settings ADD COLUMN b2_credential_id INTEGER REFERENCES credentials(id) ON DELETE SET NULL");
    if (!settings.some(({ name }) => name === "b2_enabled")) db.exec("ALTER TABLE scheduled_backup_settings ADD COLUMN b2_enabled INTEGER NOT NULL DEFAULT 0");
    if (!settings.some(({ name }) => name === "b2_rollback_target")) db.exec("ALTER TABLE scheduled_backup_settings ADD COLUMN b2_rollback_target TEXT");
    if (!runs.some(({ name }) => name === "remote_provider")) db.exec("ALTER TABLE scheduled_backup_runs ADD COLUMN remote_provider TEXT");
    if (!runs.some(({ name }) => name === "remote_destination")) db.exec("ALTER TABLE scheduled_backup_runs ADD COLUMN remote_destination TEXT");
    if (!runs.some(({ name }) => name === "upload_claim_revision")) db.exec("ALTER TABLE scheduled_backup_runs ADD COLUMN upload_claim_revision INTEGER NOT NULL DEFAULT 0");
    // The installed 1.5.0 updater can roll back before the new host script is installed.
    // Its uploader claims a row without advancing the revision used by this version.
    db.exec(`CREATE TRIGGER IF NOT EXISTS scheduled_backup_legacy_claim
      AFTER UPDATE OF upload_state ON scheduled_backup_runs
      WHEN NEW.upload_state = 'uploading' AND NEW.upload_claim_revision = OLD.upload_claim_revision
      BEGIN
        UPDATE scheduled_backup_settings SET
          b2_key_id = (SELECT username FROM credentials WHERE id = b2_credential_id AND type = 'backblaze_b2'),
          b2_key_enc = (SELECT secret_enc FROM credentials WHERE id = b2_credential_id AND type = 'backblaze_b2')
        WHERE id = 1 AND b2_enabled = 1 AND b2_bucket IS NOT NULL AND b2_key_id IS NULL;
      END;`);
    adoptLegacyBackupStorage(db);
  },
};

export default migration;
