import type { BackupSchedule, FullBackupView, ProjectBackupRun, ProjectBackupSchedule, ScheduledBackupRun, ScheduledBackupStatus } from "../api/types";

export type BackupTone = "ok" | "busy" | "warn" | "bad" | "off";
export interface BackupArchive {
  key: string;
  id: string;
  kind: "manual" | "server" | "project";
  title: string;
  at: number;
  size: number | null;
  state: string;
  tone: BackupTone;
  /** What went wrong, in the server's words. */
  problems: string[];
  /** The file is on this server, so it can be downloaded or restored from. */
  local: boolean;
  canRetryUpload: boolean;
  run?: ProjectBackupRun;
  manual?: FullBackupView;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type Run = Pick<ScheduledBackupRun, "archiveState" | "uploadState" | "localAvailable">;

/** One phrase for where an archive is, instead of an archive state beside an upload state. */
export function archiveState(run: Run): { state: string; tone: BackupTone } {
  switch (run.archiveState) {
    case "queued": return { state: "Waiting to start", tone: "busy" };
    case "running": return { state: "Being made", tone: "busy" };
    case "failed": return { state: "Failed", tone: "bad" };
    case "missed": return { state: "Missed its time", tone: "warn" };
    case "canceled": return { state: "Canceled: the schedule changed", tone: "off" };
    case "done": break;
  }
  if (run.uploadState === "done") return { state: run.localAvailable ? "Here and in Backblaze" : "In Backblaze", tone: "ok" };
  if (!run.localAvailable) return { state: "Deleted: past the number to keep", tone: "off" };
  if (run.uploadState === "failed") return { state: "Here only: the upload failed", tone: "warn" };
  if (run.uploadState === "retrying") return { state: "Here, upload will be tried again", tone: "warn" };
  if (run.uploadState === "disabled") return { state: "On this server", tone: "ok" };
  return { state: "Here, uploading", tone: "busy" };
}

const present = (values: (string | null | undefined)[]) => values.filter((value): value is string => !!value);
const canRetry = (run: Run) => run.localAvailable && (run.uploadState === "failed" || run.uploadState === "retrying");

/** Every archive Stackport made, newest first, whichever way it was started. */
export function backupArchives(manual: readonly FullBackupView[], server: readonly ScheduledBackupRun[], projects: readonly ProjectBackupRun[]): BackupArchive[] {
  return [
    ...manual.map((backup): BackupArchive => ({
      key: `manual:${backup.id}`, id: backup.id, kind: "manual", title: "Everything", at: Date.parse(backup.createdAt), size: backup.size,
      state: backup.state === "running" ? "Being made" : backup.state === "failed" ? "Failed" : "On this server",
      tone: backup.state === "running" ? "busy" : backup.state === "failed" ? "bad" : "ok",
      problems: present([backup.error, backup.warning]), local: backup.state === "done" && !!backup.file, canRetryUpload: false, manual: backup,
    })),
    ...server.map((run): BackupArchive => ({
      key: `server:${run.id}`, id: run.id, kind: "server", title: run.scope === "full" ? "Everything" : "Settings only", at: run.createdAt, size: run.size,
      ...archiveState(run), problems: present([run.archiveError, run.archiveWarning, run.uploadError]), local: run.localAvailable, canRetryUpload: canRetry(run),
    })),
    ...projects.map((run): BackupArchive => ({
      key: `project:${run.id}`, id: run.id, kind: "project", title: run.projectName, at: run.createdAt, size: run.size,
      ...archiveState(run), problems: present([run.archiveError, run.uploadError, run.restoreState === "failed" ? `Restore failed: ${run.restoreError ?? "no reason was given"}` : null]),
      local: run.localAvailable, canRetryUpload: canRetry(run), run,
    })),
  ].sort((a, b) => b.at - a.at);
}

/** "Every day at 03:00 UTC". The server runs schedules in UTC, whatever the reader's own time zone. */
export function scheduleText(schedule: Pick<BackupSchedule | ProjectBackupSchedule, "timeUtc" | "weekday">): string {
  return `${schedule.weekday === null ? "Every day" : `Every ${DAYS[schedule.weekday] ?? "week"}`} at ${schedule.timeUtc} UTC`;
}

export interface BackupVerdict { tone: "ok" | "warn" | "bad"; title: string; text: string; lastFull: number | null }

/** Would a restore work today, in one sentence, and what is missing if not. */
export function backupVerdict(status: ScheduledBackupStatus, manual: readonly FullBackupView[], now: number): BackupVerdict {
  const copies = status.latest.find(({ scope }) => scope === "full");
  const madeByHand = manual.filter(({ state, file }) => state === "done" && file).map(({ createdAt }) => Date.parse(createdAt));
  const lastFull = Math.max(copies?.localAt ?? 0, copies?.uploadedAt ?? 0, ...madeByHand) || null;
  const schedule = status.settings.schedules.find(({ scope }) => scope === "full");
  const newest = status.runs.filter(({ scope, archiveState: state }) => scope === "full" && state !== "queued" && state !== "running" && state !== "canceled").sort((a, b) => b.createdAt - a.createdAt)[0];
  const offsite = !!copies?.uploadedAt;

  if (lastFull === null) return { tone: "bad", title: "Your projects are not backed up", lastFull, text: schedule?.enabled ? "The first full backup has not finished yet." : "If this server is lost, so is everything on it. Set a schedule, or make a backup now." };
  if (newest && newest.createdAt > lastFull && (newest.archiveState === "failed" || newest.archiveState === "missed"))
    return { tone: "warn", title: newest.archiveState === "failed" ? "The last full backup failed" : "The last full backup was missed", lastFull, text: "The one before it can still be restored." };
  if (!schedule?.enabled) return { tone: "warn", title: "Nothing is backed up by itself", lastFull, text: "The last backup gets older until someone makes another." };
  const allowed = (schedule.weekday === null ? 2 : 8) * 86_400_000;
  if (now - lastFull > allowed) return { tone: "warn", title: "The last full backup is older than its schedule", lastFull, text: "Look at the archives below for what went wrong." };
  if (newest?.uploadState === "failed") return { tone: "warn", title: "The last backup is only on this server", lastFull, text: "Its upload to Backblaze failed." };
  return { tone: "ok", title: "Your projects are backed up", lastFull, text: offsite ? "There is a copy outside this server." : "The copies are on this server only. Connect Backblaze to keep one elsewhere." };
}
