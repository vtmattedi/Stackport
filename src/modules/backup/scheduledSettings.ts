import type Database from "better-sqlite3";
import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import { decryptSecret, encryptSecret } from "../../shared/crypto";

export const BACKUP_SCOPES = ["configuration", "full"] as const;
export type ScheduledBackupScope = typeof BACKUP_SCOPES[number];
const ONE_DAY = 86_400_000;

const scheduleFields = {
  enabled: z.boolean(),
  timeUtc: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  keepCount: z.number().int().min(1).max(90),
  weekday: z.number().int().min(0).max(6).nullable().optional(),
};

const b2Destination = z.object({
  region: z.string({ required_error: "Enter the Backblaze B2 region or S3 endpoint." }).trim().toLowerCase()
    .transform((value) => /^(?:https:\/\/)?s3\.([a-z0-9-]+)\.backblazeb2\.com\/?$/.exec(value)?.[1] ?? value)
    .refine((value) => /^[a-z]{2}-[a-z]{2,16}-\d{3}$/.test(value), "Enter a Backblaze B2 region such as us-west-004 or paste its standard S3 endpoint."),
  bucket: z.string({ required_error: "Enter the Backblaze B2 bucket name." }).trim().toLowerCase()
    .refine((value) => /^[a-z0-9][a-z0-9.-]{4,61}[a-z0-9]$/.test(value) && !value.includes("..") && !/^\d+\.\d+\.\d+\.\d+$/.test(value),
      "Enter the Backblaze B2 bucket name (6–63 letters, numbers, periods, or hyphens)."),
  prefix: z.string().trim().max(200, "The object prefix must be at most 200 characters.")
    .transform((value) => value.replace(/^\/+|\/+$/g, ""))
    .refine((value) => !value || (!value.includes("\\") && !/\p{Surrogate}/u.test(value) && [...value].every((char) => char >= " " && char !== "\x7f")
      && value.split("/").every((part) => part && part !== "." && part !== "..")),
    "Use a folder-style object prefix such as backups/production, with no empty, . or .. segments.").default(""),
});

export const backupDestinationInput = b2Destination.extend({
  credentialId: z.number({ invalid_type_error: "Select a saved Backblaze B2 credential.", required_error: "Select a saved Backblaze B2 credential." }).int().positive("Select a saved Backblaze B2 credential."),
  enabled: z.boolean(),
}).strict();

const legacyB2Destination = b2Destination.extend({
  keyId: z.string().trim().min(1).max(256),
  applicationKey: z.string().trim().min(1).max(1024).optional(),
}).strict();

export const backupSettingsInput = z.object({
  configuration: z.object(scheduleFields).optional(),
  full: z.object({
    ...scheduleFields,
    windowMinutes: z.number().int().min(30).max(720),
    acknowledgeDowntime: z.boolean(),
  }).optional(),
  passphrase: z.string().min(12).max(1024).optional(),
  b2: z.union([backupDestinationInput, legacyB2Destination]).nullable().optional(),
}).strict();

type SettingsInput = z.infer<typeof backupSettingsInput>;
export interface B2Target { region: string; bucket: string; prefix: string }
export interface B2Credentials extends B2Target { keyId: string; applicationKey: string }
export interface BackupSchedule {
  scope: ScheduledBackupScope; enabled: boolean; timeUtc: string; weekday: number | null;
  keepCount: number; windowMinutes: number | null; nextRun: number | null;
}
interface BackupSettingsView {
  schedules: BackupSchedule[];
  passphraseConfigured: boolean;
  b2: (B2Target & { credentialId: number; enabled: boolean; revision: string }) | null;
}
interface SettingsRow {
  passphrase_enc: string | null; b2_region: string | null; b2_bucket: string | null;
  b2_prefix: string | null; b2_credential_id: number | null; b2_enabled: number;
}
interface ScheduleRow {
  scope: ScheduledBackupScope; enabled: number; time_utc: string; weekday: number | null;
  keep_count: number; window_minutes: number | null; next_run: number | null;
}

export class ScheduledBackupError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function parseB2<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new ScheduledBackupError(400, parsed.error.issues[0]?.message ?? "Check the Backblaze B2 connection fields.");
}

export function parseBackupDestination(input: unknown): z.infer<typeof backupDestinationInput> {
  return parseB2(backupDestinationInput, input);
}

export function parseBackupSettings(input: unknown): SettingsInput {
  const parsed = backupSettingsInput.safeParse(input);
  if (parsed.success) return parsed.data;
  if (typeof input === "object" && input && "b2" in input && input.b2 != null) {
    const b2 = input.b2;
    if (typeof b2 === "object" && "keyId" in b2) parseB2(legacyB2Destination, b2);
    else parseBackupDestination(b2);
  }
  throw new ScheduledBackupError(400, "Check the backup schedule, retention, and passphrase fields.");
}

/** The tables are deliberately empty after a portable restore. Recreate disabled defaults. */
function ensureSettings(db: Database.Database): void {
  db.exec(`
    INSERT OR IGNORE INTO scheduled_backup_settings (id) VALUES (1);
    INSERT OR IGNORE INTO backup_schedules (scope, time_utc, keep_count) VALUES ('configuration', '02:00', 7);
    INSERT OR IGNORE INTO backup_schedules (scope, time_utc, weekday, keep_count, window_minutes) VALUES ('full', '03:00', 0, 3, 120);
  `);
}

function settingsRow(db: Database.Database): SettingsRow {
  const row = db.prepare("SELECT * FROM scheduled_backup_settings WHERE id = 1").get() as SettingsRow | undefined;
  if (row) return row;
  ensureSettings(db);
  return db.prepare("SELECT * FROM scheduled_backup_settings WHERE id = 1").get() as SettingsRow;
}

export function getBackupSchedules(db: Database.Database): BackupSchedule[] {
  settingsRow(db);
  const rows = db.prepare("SELECT * FROM backup_schedules ORDER BY scope").all() as ScheduleRow[];
  return rows.map((r) => ({
    scope: r.scope, enabled: !!r.enabled, timeUtc: r.time_utc, weekday: r.weekday,
    keepCount: r.keep_count, windowMinutes: r.window_minutes, nextRun: r.next_run,
  }));
}

export function nextBackupSlot(after: number, timeUtc: string, weekday: number | null): number {
  const [hour, minute] = timeUtc.split(":").map(Number);
  const day = new Date(after);
  const weekdayOffset = weekday === null ? 0 : (weekday - day.getUTCDay() + 7) % 7;
  const candidate = day.setUTCHours(hour, minute, 0, 0) + weekdayOffset * ONE_DAY;
  return candidate > after ? candidate : candidate + (weekday === null ? ONE_DAY : 7 * ONE_DAY);
}

function targetOf(row: SettingsRow): B2Target | null {
  return row.b2_region && row.b2_bucket ? { region: row.b2_region, bucket: row.b2_bucket, prefix: row.b2_prefix ?? "" } : null;
}

function b2Connection(row: SettingsRow): BackupSettingsView["b2"] {
  const target = targetOf(row);
  if (!target || !row.b2_credential_id) return null;
  const credentialId = row.b2_credential_id;
  const revision = createHash("sha256").update(JSON.stringify([target.region, target.bucket, target.prefix, credentialId])).digest("hex");
  return { ...target, credentialId, enabled: !!row.b2_enabled, revision };
}

export function getBackupSettings(db: Database.Database): BackupSettingsView {
  const row = settingsRow(db);
  return {
    schedules: getBackupSchedules(db), passphraseConfigured: Boolean(row.passphrase_enc),
    b2: b2Connection(row),
  };
}

export function currentB2Target(db: Database.Database): B2Target | null {
  const row = settingsRow(db);
  return row.b2_enabled && row.b2_credential_id ? targetOf(row) : null;
}

export function backupPassphrase(db: Database.Database): string {
  const encrypted = settingsRow(db).passphrase_enc;
  if (!encrypted) throw new ScheduledBackupError(400, "Save an archive passphrase first.");
  try { return decryptSecret(encrypted); } catch { throw new ScheduledBackupError(409, "The saved archive passphrase cannot be decrypted. Restore the encryption key or save a new passphrase."); }
}

export function b2Credentials(db: Database.Database, draft?: z.infer<typeof backupDestinationInput>, expectedRevision?: unknown): B2Credentials {
  const target = draft ?? b2Connection(settingsRow(db));
  if (expectedRevision !== undefined && (!target || !("revision" in target) || target.revision !== expectedRevision)) {
    throw new ScheduledBackupError(409, "The saved backup destination changed. Reopen the backup list before continuing.");
  }
  const credential = b2Credential(db, target?.credentialId ?? null);
  if (draft && !credential) throw new ScheduledBackupError(400, "Select a saved Backblaze B2 credential.");
  if (!target || !credential) throw new ScheduledBackupError(409, "Configure Backblaze B2 first.");
  try { return { region: target.region, bucket: target.bucket, prefix: target.prefix, keyId: credential.username, applicationKey: decryptSecret(credential.secret_enc) }; }
  catch { throw new ScheduledBackupError(409, "The saved Backblaze B2 key cannot be decrypted. Restore the encryption key or enter the key again."); }
}

function b2Credential(db: Database.Database, id: number | null): { username: string; secret_enc: string } | undefined {
  return db.prepare("SELECT username, secret_enc FROM credentials WHERE id = ? AND type = 'backblaze_b2' AND username IS NOT NULL").get(id) as
    { username: string; secret_enc: string } | undefined;
}

const b2Listeners = new WeakMap<Database.Database, Set<() => void>>();

export function onB2SettingsChange(db: Database.Database, listener: () => void): () => void {
  const listeners = b2Listeners.get(db) ?? new Set<() => void>();
  listeners.add(listener);
  b2Listeners.set(db, listeners);
  return () => { listeners.delete(listener); };
}

function b2Config(row: SettingsRow): string {
  return JSON.stringify([row.b2_region, row.b2_bucket, row.b2_prefix, row.b2_credential_id, row.b2_enabled]);
}

export function saveBackupSettings(db: Database.Database, input: SettingsInput, now: number): BackupSettingsView {
  let changed = false;
  const saved = db.transaction(() => {
    const current = settingsRow(db);
    if (input.passphrase !== undefined) {
      if (db.prepare("SELECT 1 FROM scheduled_backup_runs WHERE archive_state IN ('queued', 'running')").get()) {
        throw new ScheduledBackupError(409, "Wait for the current scheduled backup to finish before changing the archive passphrase.");
      }
      db.prepare("UPDATE scheduled_backup_settings SET passphrase_enc = ? WHERE id = 1").run(encryptSecret(input.passphrase));
    }
    if (input.b2 === null) {
      db.prepare("UPDATE scheduled_backup_settings SET b2_region = NULL, b2_bucket = NULL, b2_prefix = NULL, b2_credential_id = NULL, b2_enabled = 0 WHERE id = 1").run();
    } else if (input.b2) {
      const target = input.b2;
      let credentialId = "credentialId" in target ? target.credentialId : current.b2_credential_id;
      if ("keyId" in target && target.applicationKey) {
        const timestamp = new Date(now).toISOString();
        credentialId = Number(db.prepare(`INSERT INTO credentials (type, alias, username, secret_enc, created_at, updated_at)
          VALUES ('backblaze_b2', ?, ?, ?, ?, ?)`).run(`backblaze-backup-${randomUUID().slice(0, 8)}`, target.keyId, encryptSecret(target.applicationKey), timestamp, timestamp).lastInsertRowid);
      }
      const credential = b2Credential(db, credentialId);
      if (!credential || ("keyId" in target && target.keyId !== credential.username)) throw new ScheduledBackupError(400, "Select a saved Backblaze B2 credential.");
      db.prepare("UPDATE scheduled_backup_settings SET b2_region = ?, b2_bucket = ?, b2_prefix = ?, b2_credential_id = ?, b2_enabled = ? WHERE id = 1")
        .run(target.region, target.bucket, target.prefix, credentialId, "enabled" in target && !target.enabled ? 0 : 1);
    }
    for (const previous of getBackupSchedules(db)) {
      const revised = previous.scope === "configuration" ? input.configuration : input.full;
      if (!revised) continue;
      if (revised.enabled) backupPassphrase(db);
      if (previous.scope === "full" && input.full?.enabled && !input.full.acknowledgeDowntime) {
        throw new ScheduledBackupError(400, "Acknowledge that full backups stop running projects.");
      }
      const weekday = revised.weekday ?? null;
      const window = previous.scope === "full" ? input.full?.windowMinutes ?? null : null;
      const unchanged = previous.enabled && revised.enabled && previous.timeUtc === revised.timeUtc && previous.weekday === weekday;
      if (!unchanged || previous.windowMinutes !== window) {
        db.prepare(`UPDATE scheduled_backup_runs SET archive_state = 'canceled', finished_at = ?, upload_state = 'disabled'
          WHERE scope = ? AND archive_state = 'queued' AND scheduled_for IS NOT NULL`).run(now, previous.scope);
      }
      const next = revised.enabled ? (unchanged && previous.nextRun !== null ? previous.nextRun : nextBackupSlot(now, revised.timeUtc, weekday)) : null;
      db.prepare("UPDATE backup_schedules SET enabled = ?, time_utc = ?, weekday = ?, keep_count = ?, window_minutes = ?, next_run = ? WHERE scope = ?")
        .run(revised.enabled ? 1 : 0, revised.timeUtc, weekday, revised.keepCount, window, next, previous.scope);
    }
    if (input.b2 !== undefined) {
      changed = b2Config(current) !== b2Config(settingsRow(db));
    }
    return getBackupSettings(db);
  }).immediate();
  if (changed) for (const listener of b2Listeners.get(db) ?? []) listener();
  return saved;
}
