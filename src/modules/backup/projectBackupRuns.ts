import { INSTANCE_NAMES_SQL, INSTANCE_DISPLAY_NAME_SQL } from "../projects/types";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { z } from "zod";
import { ensureInstanceIdentity } from "./instance";
import { BACKUP_ID, projectBackupName } from "./backupFiles";
import { automaticBackupDestination } from "./externalStorage";
import { activeArchive } from "./scheduledRuns";
import { backupPassphrase, nextBackupSlot, ScheduledBackupError } from "./scheduledSettings";

/**
 * Each project's own backup schedule. A run copies one project the way its copy mode says (projectBackupSettings.ts), keeps that project's archive
 * locally, and uploads it to the automatic offsite destination under `<prefix>/<instance>/projects/<project>/`. It runs beside the full and
 * configuration schedules, never at the same time as one of them.
 */

type ArchiveState = "queued" | "running" | "done" | "failed" | "missed" | "canceled";
type UploadState = "disabled" | "pending" | "uploading" | "retrying" | "done" | "failed";
type RestoreState = "running" | "done" | "failed";

export interface ProjectBackupRun {
  id: string; instance_id: number; project_name: string; scheduled_for: number | null;
  created_at: number; finished_at: number | null; archive_state: ArchiveState; archive_error: string | null;
  size: number | null; sha256: string | null; pruned_at: number | null;
  upload_state: UploadState; upload_error: string | null; upload_attempts: number; upload_retry_at: number | null; uploaded_at: number | null;
  remote_provider: string | null; remote_destination: string | null; remote_bucket: string | null; remote_key: string | null;
  restore_state: RestoreState | null; restore_error: string | null; restored_project_id: number | null; restored_name: string | null;
}

export interface ProjectBackupRunView {
  id: string; projectId: number; projectName: string; scheduledFor: number | null; createdAt: number; finishedAt: number | null;
  archiveState: ArchiveState; archiveError: string | null; size: number | null; localAvailable: boolean;
  uploadState: UploadState; uploadError: string | null; uploadRetryAt: number | null; uploadedAt: number | null;
  bucket: string | null; objectKey: string | null;
  restoreState: RestoreState | null; restoreError: string | null; restoredProjectId: number | null; restoredName: string | null;
}

export interface ProjectBackupSchedule { enabled: boolean; timeUtc: string; weekday: number | null; keepCount: number; nextRun: number | null }
export interface ProjectBackupScheduleView extends ProjectBackupSchedule { projectId: number; projectName: string }

export const DEFAULT_PROJECT_SCHEDULE: ProjectBackupSchedule = { enabled: false, timeUtc: "04:00", weekday: null, keepCount: 7, nextRun: null };

export const projectBackupScheduleInput = z.object({
  enabled: z.boolean(),
  timeUtc: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  weekday: z.number().int().min(0).max(6).nullable().optional(),
  keepCount: z.number().int().min(1).max(90),
}).strict();
export type ProjectBackupScheduleInput = z.infer<typeof projectBackupScheduleInput>;

interface ScheduleRow { instance_id: number; enabled: number; time_utc: string; weekday: number | null; keep_count: number; next_run: number | null }

function scheduleOf(row: ScheduleRow | undefined): ProjectBackupSchedule {
  return row ? { enabled: !!row.enabled, timeUtc: row.time_utc, weekday: row.weekday, keepCount: row.keep_count, nextRun: row.next_run } : { ...DEFAULT_PROJECT_SCHEDULE };
}

export function projectBackupSchedule(db: Database.Database, projectId: number): ProjectBackupSchedule {
  return scheduleOf(db.prepare("SELECT * FROM project_backup_schedules WHERE instance_id = ?").get(projectId) as ScheduleRow | undefined);
}

export function listProjectBackupSchedules(db: Database.Database): ProjectBackupScheduleView[] {
  const projects = db.prepare(`${INSTANCE_NAMES_SQL} ORDER BY name COLLATE NOCASE, id`).all() as { id: number; name: string }[];
  return projects.map((project) => ({ projectId: project.id, projectName: project.name, ...projectBackupSchedule(db, project.id) }));
}

export function parseProjectBackupSchedule(body: unknown): ProjectBackupScheduleInput {
  const parsed = projectBackupScheduleInput.safeParse(body);
  if (!parsed.success) throw new ScheduledBackupError(400, "Check the project's backup schedule and retention.");
  return parsed.data;
}

export function saveProjectBackupSchedule(db: Database.Database, projectId: number, input: ProjectBackupScheduleInput, now: number): ProjectBackupScheduleView {
  return db.transaction(() => {
    const project = db.prepare(`${INSTANCE_NAMES_SQL} WHERE i.id = ?`).get(projectId) as { id: number; name: string } | undefined;
    if (!project) throw new ScheduledBackupError(404, "The instance does not exist.");
    if (input.enabled) backupPassphrase(db);
    const previous = projectBackupSchedule(db, projectId);
    const weekday = input.weekday ?? null;
    const unchanged = previous.enabled && input.enabled && previous.timeUtc === input.timeUtc && previous.weekday === weekday;
    if (!unchanged) {
      db.prepare(`UPDATE project_backup_runs SET archive_state = 'canceled', finished_at = ?, upload_state = 'disabled'
        WHERE instance_id = ? AND archive_state = 'queued' AND scheduled_for IS NOT NULL`).run(now, projectId);
    }
    const next = input.enabled ? (unchanged && previous.nextRun !== null ? previous.nextRun : nextBackupSlot(now, input.timeUtc, weekday)) : null;
    db.prepare(`INSERT INTO project_backup_schedules (instance_id, enabled, time_utc, weekday, keep_count, next_run, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(instance_id) DO UPDATE SET enabled = excluded.enabled, time_utc = excluded.time_utc, weekday = excluded.weekday,
        keep_count = excluded.keep_count, next_run = excluded.next_run, updated_at = excluded.updated_at`)
      .run(projectId, input.enabled ? 1 : 0, input.timeUtc, weekday, input.keepCount, next, new Date(now).toISOString());
    return { projectId, projectName: project.name, ...projectBackupSchedule(db, projectId) };
  }).immediate();
}

/** Where a project's archive goes in the offsite bucket. backblaze.ts accepts exactly this shape for a download. */
export function projectBackupKey(prefix: string, instanceId: string, projectId: number, id: string): string {
  return [prefix, instanceId, "projects", String(projectId), projectBackupName(projectId, id)].filter(Boolean).join("/");
}

export function projectBackupRun(db: Database.Database, id: string): ProjectBackupRun | null {
  if (!BACKUP_ID.test(id)) return null;
  return db.prepare("SELECT * FROM project_backup_runs WHERE id = ?").get(id) as ProjectBackupRun | undefined ?? null;
}

export function activeProjectArchive(db: Database.Database): ProjectBackupRun | null {
  return db.prepare("SELECT * FROM project_backup_runs WHERE archive_state IN ('queued', 'running')").get() as ProjectBackupRun | undefined ?? null;
}

function fullBackupBusy(db: Database.Database): boolean {
  return Boolean(db.prepare("SELECT 1 FROM full_backups WHERE state = 'running' OR quiesced_json <> '{}' LIMIT 1").get());
}

function insertRun(db: Database.Database, project: { id: number; name: string }, now: number, scheduledFor: number | null): ProjectBackupRun {
  const target = automaticBackupDestination(db);
  const id = randomUUID();
  const key = target ? projectBackupKey(target.prefix, ensureInstanceIdentity(db).id, project.id, id) : null;
  db.prepare(`
    INSERT INTO project_backup_runs (
      id, instance_id, project_name, scheduled_for, created_at, archive_state, upload_state,
      remote_provider, remote_destination, remote_bucket, remote_prefix, remote_key
    ) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)
  `).run(id, project.id, project.name, scheduledFor, now, target ? "pending" : "disabled",
    target?.provider ?? null, target?.identity ?? null, target?.label ?? null, target?.prefix ?? null, key);
  return projectBackupRun(db, id)!;
}

export function queueProjectBackupNow(db: Database.Database, projectId: number, now: number): ProjectBackupRun {
  return db.transaction(() => {
    const project = db.prepare(`${INSTANCE_NAMES_SQL} WHERE i.id = ?`).get(projectId) as { id: number; name: string } | undefined;
    if (!project) throw new ScheduledBackupError(404, "The instance does not exist.");
    backupPassphrase(db);
    if (activeProjectArchive(db)) throw new ScheduledBackupError(409, "Another project backup is queued or running. Try again when it has finished.");
    if (activeArchive(db) || fullBackupBusy(db)) throw new ScheduledBackupError(409, "A backup is running or a project is awaiting backup recovery.");
    return insertRun(db, project, now, null);
  }).immediate();
}

/** Like the full schedule, a slot is advanced only when it is claimed, and missed slots collapse into one run. One project archive is made at a time. */
export function queueDueProjectBackup(db: Database.Database, now: number): ProjectBackupRun | null {
  return db.transaction(() => {
    if (activeProjectArchive(db) || activeArchive(db)) return null;
    const due = db.prepare(`
      SELECT s.*, ${INSTANCE_DISPLAY_NAME_SQL} AS project_name FROM project_backup_schedules s JOIN project_instances i ON i.id = s.instance_id JOIN projects p ON p.id = i.project_id
      WHERE s.enabled = 1 AND s.next_run IS NOT NULL AND s.next_run <= ? ORDER BY s.next_run, s.instance_id LIMIT 1
    `).get(now) as (ScheduleRow & { project_name: string }) | undefined;
    if (!due) return null;
    const period = (due.weekday === null ? 1 : 7) * 86_400_000;
    const slot = Math.max(due.next_run!, nextBackupSlot(now - period, due.time_utc, due.weekday));
    db.prepare("UPDATE project_backup_schedules SET next_run = ? WHERE instance_id = ?").run(nextBackupSlot(now, due.time_utc, due.weekday), due.instance_id);
    return insertRun(db, { id: due.instance_id, name: due.project_name }, now, slot);
  }).immediate();
}

export function claimProjectUpload(db: Database.Database, now: number): ProjectBackupRun | null {
  return db.transaction((): ProjectBackupRun | null => {
    if (db.prepare("SELECT 1 FROM project_backup_runs WHERE upload_state = 'uploading'").get()) return null;
    const candidate = db.prepare(`
      SELECT * FROM project_backup_runs
      WHERE archive_state = 'done' AND pruned_at IS NULL
        AND (upload_state = 'pending' OR (upload_state = 'retrying' AND upload_retry_at <= ?))
      ORDER BY created_at LIMIT 1
    `).get(now) as ProjectBackupRun | undefined;
    if (!candidate) return null;
    db.prepare("UPDATE project_backup_runs SET upload_state = 'uploading', upload_attempts = upload_attempts + 1, upload_retry_at = NULL WHERE id = ?").run(candidate.id);
    return { ...candidate, upload_state: "uploading", upload_attempts: candidate.upload_attempts + 1, upload_retry_at: null };
  }).immediate();
}

export function retryProjectUpload(db: Database.Database, id: string): void {
  const run = projectBackupRun(db, id);
  if (!run || run.archive_state !== "done" || run.pruned_at !== null) throw new ScheduledBackupError(404, "That local archive is unavailable.");
  if (run.upload_state !== "failed" && run.upload_state !== "retrying") throw new ScheduledBackupError(409, "This upload does not need a retry.");
  db.prepare("UPDATE project_backup_runs SET upload_state = 'pending', upload_attempts = 0, upload_retry_at = NULL, upload_error = NULL WHERE id = ?").run(id);
}

export function projectBackupRunView(run: ProjectBackupRun): ProjectBackupRunView {
  return {
    id: run.id, projectId: run.instance_id, projectName: run.project_name, scheduledFor: run.scheduled_for, createdAt: run.created_at,
    finishedAt: run.finished_at, archiveState: run.archive_state, archiveError: run.archive_error, size: run.size,
    localAvailable: run.archive_state === "done" && run.pruned_at === null,
    uploadState: run.upload_state, uploadError: run.upload_error, uploadRetryAt: run.upload_retry_at, uploadedAt: run.uploaded_at,
    bucket: run.remote_bucket, objectKey: run.remote_key,
    restoreState: run.restore_state, restoreError: run.restore_error, restoredProjectId: run.restored_project_id, restoredName: run.restored_name,
  };
}

/** The latest runs, plus every archive that can still be restored from here or from the offsite copy. */
export function projectBackupHistory(db: Database.Database): ProjectBackupRunView[] {
  const rows = db.prepare(`
    SELECT * FROM project_backup_runs WHERE id IN (
      SELECT id FROM project_backup_runs ORDER BY created_at DESC, rowid DESC LIMIT 50
    ) OR (archive_state = 'done' AND (pruned_at IS NULL OR upload_state = 'done')) ORDER BY created_at DESC, rowid DESC LIMIT 500
  `).all() as ProjectBackupRun[];
  return rows.map(projectBackupRunView);
}
