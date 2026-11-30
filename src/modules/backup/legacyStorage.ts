import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

/** Move legacy writes back into Credentials after an upgrade or a rollback. */
export function adoptLegacyBackupStorage(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`UPDATE scheduled_backup_runs SET remote_provider = 'backblaze-b2',
      remote_destination = json_array(remote_region, remote_bucket, COALESCE(remote_prefix, ''))
      WHERE remote_key IS NOT NULL AND remote_provider IS NULL AND remote_region IS NOT NULL AND remote_bucket IS NOT NULL`);
    const legacy = db.prepare("SELECT b2_key_id, b2_key_enc, b2_rollback_target FROM scheduled_backup_settings WHERE id = 1").get() as
      { b2_key_id: string | null; b2_key_enc: string | null; b2_rollback_target: string | null } | undefined;
    if (!legacy) return;
    if (legacy.b2_key_id && legacy.b2_key_enc) {
      const existing = db.prepare("SELECT id FROM credentials WHERE type = 'backblaze_b2' AND username = ? AND secret_enc = ? LIMIT 1")
        .get(legacy.b2_key_id, legacy.b2_key_enc) as { id: number } | undefined;
      const timestamp = new Date().toISOString();
      const credentialId = existing?.id ?? Number(db.prepare(`INSERT INTO credentials (type, alias, username, secret_enc, created_at, updated_at)
        VALUES ('backblaze_b2', ?, ?, ?, ?, ?)`)
        .run(`backblaze-backup-${randomUUID().slice(0, 8)}`, legacy.b2_key_id, legacy.b2_key_enc, timestamp, timestamp).lastInsertRowid);
      db.prepare("UPDATE scheduled_backup_settings SET b2_credential_id = ?, b2_enabled = 1 WHERE id = 1").run(credentialId);
    } else if (legacy.b2_rollback_target) {
      db.exec(`UPDATE scheduled_backup_settings SET b2_region = json_extract(b2_rollback_target, '$[0]'),
        b2_bucket = json_extract(b2_rollback_target, '$[1]'), b2_prefix = json_extract(b2_rollback_target, '$[2]')
        WHERE id = 1 AND b2_bucket IS NULL`);
    }
    db.exec(`UPDATE scheduled_backup_settings SET b2_key_id = NULL, b2_key_enc = NULL, b2_rollback_target = NULL
      WHERE id = 1 AND (b2_key_id IS NOT NULL OR b2_key_enc IS NOT NULL OR b2_rollback_target IS NOT NULL)`);
  }).immediate();
}

/** The host calls this with the application stopped, immediately before starting 1.5.0. */
export function prepareLegacyBackupStorage(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`UPDATE scheduled_backup_settings SET
      b2_key_id = (SELECT username FROM credentials WHERE id = b2_credential_id AND type = 'backblaze_b2'),
      b2_key_enc = (SELECT secret_enc FROM credentials WHERE id = b2_credential_id AND type = 'backblaze_b2')
      WHERE id = 1 AND b2_enabled = 1;
      UPDATE scheduled_backup_settings SET b2_rollback_target = json_array(b2_region, b2_bucket, b2_prefix),
        b2_region = NULL, b2_bucket = NULL, b2_prefix = NULL
      WHERE id = 1 AND b2_enabled = 0 AND b2_bucket IS NOT NULL;
      UPDATE scheduled_backup_runs SET remote_region = json_extract(remote_destination, '$[0]'),
        remote_bucket = json_extract(remote_destination, '$[1]'), remote_prefix = json_extract(remote_destination, '$[2]')
      WHERE remote_provider = 'backblaze-b2' AND remote_destination IS NOT NULL;`);
  }).immediate();
}
