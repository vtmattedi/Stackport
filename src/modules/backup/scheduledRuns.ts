import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { ensureInstanceIdentity } from "./instance";
import { BACKUP_ID, scheduledBackupName } from "./backupFiles";
import { BACKUP_SCOPES, getBackupSchedules, nextBackupSlot, ScheduledBackupError, type ScheduledBackupScope } from "./scheduledSettings";
import { automaticBackupDestination } from "./externalStorage";

type ArchiveState = "queued" | "running" | "done" | "failed" | "missed" | "canceled";
type UploadState = "disabled" | "pending" | "uploading" | "retrying" | "done" | "failed";

export interface BackupRun {
  id: string; scope: ScheduledBackupScope; scheduled_for: number | null; window_ends_at: number | null;
  created_at: number; finished_at: number | null; archive_state: ArchiveState; archive_error: string | null; archive_warning?: string | null;
  size: number | null; sha256: string | null; pruned_at: number | null;
  upload_state: UploadState; upload_error: string | null; upload_attempts: number; upload_retry_at: number | null; uploaded_at: number | null;
  remote_bucket: string | null; remote_key: string | null;
  remote_provider: string | null; remote_destination: string | null;
}
interface BackupRunView {
  id: string; scope: ScheduledBackupScope; scheduledFor: number | null; createdAt: number; finishedAt: number | null;
  archiveState: ArchiveState; archiveError: string | null; archiveWarning: string | null; size: number | null; sha256: string | null; localAvailable: boolean;
  uploadState: UploadState; uploadError: string | null; uploadAttempts: number; uploadRetryAt: number | null;
  uploadedAt: number | null; bucket: string | null; objectKey: string | null;
}
interface BackupRunHistory {
  runs: BackupRunView[];
  latest: { scope: ScheduledBackupScope; localAt: number | null; uploadedAt: number | null }[];
  recoveringProjects: boolean;
}

export function backupRun(db: Database.Database, id: string): BackupRun | null {
  if (!BACKUP_ID.test(id)) return null;
  return db.prepare("SELECT * FROM scheduled_backup_runs WHERE id = ?").get(id) as BackupRun | undefined ?? null;
}

export function activeArchive(db: Database.Database): BackupRun | null {
  return db.prepare("SELECT * FROM scheduled_backup_runs WHERE archive_state IN ('queued', 'running')").get() as BackupRun | undefined ?? null;
}

function fullBackupBusy(db: Database.Database): boolean {
  return Boolean(db.prepare("SELECT 1 FROM full_backups WHERE state = 'running' OR quiesced_json <> '{}' LIMIT 1").get());
}

function insertRun(db: Database.Database, scope: ScheduledBackupScope, now: number, scheduledFor: number | null, windowEndsAt: number | null): BackupRun {
  const missed = windowEndsAt !== null && now >= windowEndsAt;
  const target = missed ? null : automaticBackupDestination(db);
  const id = randomUUID();
  const key = target ? [target.prefix, ensureInstanceIdentity(db).id, scope, scheduledBackupName(scope, id)].filter(Boolean).join("/") : null;
  db.prepare(`
    INSERT INTO scheduled_backup_runs (
      id, scope, scheduled_for, window_ends_at, created_at, finished_at, archive_state, archive_error,
      upload_state, remote_destination, remote_bucket, remote_key, remote_provider, remote_region, remote_prefix
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, scope, scheduledFor, windowEndsAt, now, missed ? now : null, missed ? "missed" : "queued",
    missed ? "The backup window ended before the backup could start." : null, target ? "pending" : "disabled",
    target?.identity ?? null, target?.label ?? null, key, target?.provider ?? null, target?.legacyRegion ?? null, target?.prefix ?? null);
  return backupRun(db, id)!;
}

export function queueBackupNow(db: Database.Database, scope: ScheduledBackupScope, now: number): BackupRun {
  return db.transaction(() => {
    if (activeArchive(db) || fullBackupBusy(db)) throw new ScheduledBackupError(409, "A backup is running or a project is awaiting backup recovery.");
    return insertRun(db, scope, now, null, null);
  }).immediate();
}

/** Scheduled slots are only advanced when claimed. A restart collapses missed slots into the latest one. */
export function queueDueBackup(db: Database.Database, now: number): BackupRun | null {
  return db.transaction(() => {
    if (activeArchive(db)) return null;
    const due = getBackupSchedules(db).filter((schedule) => schedule.nextRun !== null && schedule.nextRun <= now)
      .sort((a, b) => a.nextRun! - b.nextRun!)[0];
    if (!due) return null;
    const period = (due.weekday === null ? 1 : 7) * 86_400_000;
    const slot = Math.max(due.nextRun!, nextBackupSlot(now - period, due.timeUtc, due.weekday));
    const windowEnd = due.windowMinutes === null ? null : slot + due.windowMinutes * 60_000;
    if (fullBackupBusy(db) && (windowEnd === null || now < windowEnd)) return null;
    const next = nextBackupSlot(now, due.timeUtc, due.weekday);
    db.prepare("UPDATE backup_schedules SET next_run = ? WHERE scope = ?").run(next, due.scope);
    return insertRun(db, due.scope, now, slot, windowEnd);
  }).immediate();
}

export function claimUpload(db: Database.Database, now: number): BackupRun | null {
  return db.transaction((): BackupRun | null => {
    if (db.prepare("SELECT 1 FROM scheduled_backup_runs WHERE upload_state = 'uploading'").get()) return null;
    const candidate = db.prepare(`
      SELECT * FROM scheduled_backup_runs
      WHERE archive_state = 'done' AND pruned_at IS NULL
        AND (upload_state = 'pending' OR (upload_state = 'retrying' AND upload_retry_at <= ?))
      ORDER BY created_at LIMIT 1
    `).get(now) as BackupRun | undefined;
    if (!candidate) return null;
    db.prepare(`UPDATE scheduled_backup_runs SET upload_state = 'uploading', upload_attempts = upload_attempts + 1,
      upload_retry_at = NULL, upload_claim_revision = upload_claim_revision + 1 WHERE id = ?`)
      .run(candidate.id);
    return { ...candidate, upload_state: "uploading", upload_attempts: candidate.upload_attempts + 1, upload_retry_at: null };
  }).immediate();
}

export function retryBackupUpload(db: Database.Database, id: string): void {
  const run = backupRun(db, id);
  if (!run || run.archive_state !== "done" || run.pruned_at !== null) throw new ScheduledBackupError(404, "That local archive is unavailable.");
  if (run.upload_state !== "failed" && run.upload_state !== "retrying") throw new ScheduledBackupError(409, "This upload does not need a retry.");
  db.prepare("UPDATE scheduled_backup_runs SET upload_state = 'pending', upload_attempts = 0, upload_retry_at = NULL, upload_error = NULL WHERE id = ?")
    .run(id);
}

export function backupRunView(run: BackupRun): BackupRunView {
  return {
    id: run.id, scope: run.scope, scheduledFor: run.scheduled_for, createdAt: run.created_at,
    finishedAt: run.finished_at, archiveState: run.archive_state, archiveError: run.archive_error, archiveWarning: run.archive_warning ?? null,
    size: run.size, sha256: run.sha256, localAvailable: run.archive_state === "done" && run.pruned_at === null,
    uploadState: run.upload_state, uploadError: run.upload_error, uploadAttempts: run.upload_attempts,
    uploadRetryAt: run.upload_retry_at, uploadedAt: run.uploaded_at, bucket: run.remote_bucket, objectKey: run.remote_key,
  };
}

export function backupRunHistory(db: Database.Database): BackupRunHistory {
  const rows = db.prepare(`
    SELECT * FROM scheduled_backup_runs WHERE id IN (
      SELECT id FROM scheduled_backup_runs ORDER BY created_at DESC, rowid DESC LIMIT 25
    ) OR (archive_state = 'done' AND pruned_at IS NULL) ORDER BY created_at DESC, rowid DESC
  `).all() as BackupRun[];
  const latest = BACKUP_SCOPES.map((scope) => ({
    scope,
    localAt: (db.prepare("SELECT MAX(finished_at) AS at FROM scheduled_backup_runs WHERE scope = ? AND archive_state = 'done' AND pruned_at IS NULL")
      .get(scope) as { at: number | null }).at,
    uploadedAt: (db.prepare("SELECT MAX(uploaded_at) AS at FROM scheduled_backup_runs WHERE scope = ? AND upload_state = 'done'")
      .get(scope) as { at: number | null }).at,
  }));
  return { runs: rows.map(backupRunView), latest, recoveringProjects: Boolean(db.prepare("SELECT 1 FROM full_backups WHERE quiesced_json <> '{}' LIMIT 1").get()) };
}
