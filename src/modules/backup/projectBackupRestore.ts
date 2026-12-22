/* eslint-disable security/detect-non-literal-fs-filename -- paths are Stackport's own backup directory and names made from validated run IDs. */
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { auditLog, logger } from "../../shared/logger";
import { ensureBackupSpace, projectBackupFile, restorePlanExists, scheduledBackupsDir } from "./backupFiles";
import { externalBackupStorage } from "./externalStorage";
import { importProject, ProjectArchiveError } from "./projectArchive";
import { projectBackupRun, type ProjectBackupRun } from "./projectBackupRuns";
import { backupPassphrase, ScheduledBackupError } from "./scheduledSettings";
import { DockerVolumeEngine, type VolumeEngine } from "./volumeEngine";

/**
 * Restores one project from its own backup, as a new project next to the others: nothing that exists is replaced or merged, and the restored
 * project is not started. The local archive is used while it is kept; otherwise the offsite copy is downloaded and checked against the run's SHA-256.
 */

export const projectRestoreDeps = {
  engine: (): Promise<VolumeEngine | null> => DockerVolumeEngine.create(),
};

const running = new Set<string>();

function finish(db: Database.Database, id: string, outcome: { error: string } | { projectId: number; name: string }): void {
  if ("error" in outcome) {
    db.prepare("UPDATE project_backup_runs SET restore_state = 'failed', restore_error = ? WHERE id = ?").run(outcome.error.slice(0, 1500), id);
  } else {
    db.prepare("UPDATE project_backup_runs SET restore_state = 'done', restore_error = NULL, restored_project_id = ?, restored_name = ? WHERE id = ?")
      .run(outcome.projectId, outcome.name, id);
  }
}

async function downloadOffsite(db: Database.Database, run: ProjectBackupRun, file: string, signal: AbortSignal): Promise<void> {
  if (run.upload_state !== "done" || !run.remote_provider || !run.remote_key || run.size === null || !run.sha256) {
    throw new ScheduledBackupError(404, "This archive is no longer kept here and has no offsite copy.");
  }
  await ensureBackupSpace(scheduledBackupsDir(), run.size);
  const download = await externalBackupStorage(db, run.remote_provider).download(run.remote_key, signal);
  const hash = createHash("sha256");
  try {
    download.stream.on("data", (chunk: Buffer) => hash.update(chunk));
    await pipeline(download.stream, fs.createWriteStream(file, { mode: 0o600 }), { signal });
  } finally { download.close(); }
  if (fs.statSync(file).size !== run.size || hash.digest("hex") !== run.sha256) {
    throw new ScheduledBackupError(409, "The offsite copy does not match the archive this backup made.");
  }
}

/** Checks what can be checked at once, then restores in the background. The run's restore fields report the outcome. */
export function startProjectRestore(db: Database.Database, id: string, name: string, user: string): void {
  const run = projectBackupRun(db, id);
  if (!run || run.archive_state !== "done") throw new ScheduledBackupError(404, "That project backup is unavailable.");
  if (run.pruned_at !== null && run.upload_state !== "done") throw new ScheduledBackupError(404, "This archive is no longer kept here and has no offsite copy.");
  if (restorePlanExists()) throw new ScheduledBackupError(409, "An instance restore is in progress.");
  if (running.size || run.restore_state === "running") throw new ScheduledBackupError(409, "A project restore is already running.");
  const projectName = name.trim();
  if (!projectName || projectName.length > 200) throw new ScheduledBackupError(400, "Give the restored project a name of 1 to 200 characters.");
  if (db.prepare("SELECT 1 FROM projects WHERE lower(name) = lower(?)").get(projectName)) {
    throw new ScheduledBackupError(409, `A project named "${projectName}" already exists. Choose another name for the restored copy.`);
  }
  const passphrase = backupPassphrase(db);
  running.add(id);
  db.prepare("UPDATE project_backup_runs SET restore_state = 'running', restore_error = NULL, restored_project_id = NULL, restored_name = ? WHERE id = ?").run(projectName, id);
  auditLog(user, "project-backup.restore.started", id, "ok", { projectId: run.instance_id, name: projectName });
  const local = projectBackupFile(run.instance_id, id);
  const downloaded = path.join(scheduledBackupsDir(), `.restore-${id}.spbackup`);
  void (async () => {
    try {
      const useLocal = run.pruned_at === null && run.size !== null && fs.existsSync(local) && fs.statSync(local).size === run.size;
      if (!useLocal) await downloadOffsite(db, run, downloaded, AbortSignal.timeout(6 * 60 * 60 * 1000));
      const result = await importProject({
        archivePath: useLocal ? local : downloaded, passphrase, name: projectName, db,
        engine: await projectRestoreDeps.engine(), allowRawNginx: true,
      });
      finish(db, id, { projectId: result.projectId, name: result.name });
      auditLog(user, "project-backup.restore.finished", id, "ok", { projectId: result.projectId, warnings: result.warnings.length });
    } catch (error) {
      const message = error instanceof ScheduledBackupError || error instanceof ProjectArchiveError || error instanceof Error ? error.message : "The project could not be restored.";
      finish(db, id, { error: message });
      auditLog(user, "project-backup.restore.finished", id, "fail", { error: message });
      logger.warn({ id }, "project-backup.restore-failed");
    } finally {
      running.delete(id);
      fs.rmSync(downloaded, { force: true });
    }
  })();
}

/** For tests: wait until no restore is running. */
export async function projectRestoresIdle(timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (running.size) {
    if (Date.now() > deadline) throw new Error("A project restore is still running.");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
