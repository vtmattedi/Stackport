import fs from "node:fs";
import { Router, type Response } from "express";
import { z } from "zod";
import { getDatabase } from "../../config/database";
import { requireAuth } from "../../modules/identity/middleware/session";
import { B2Error } from "../../modules/backup/backblaze";
import { BACKUP_PROVIDER, testExternalBackupStorage } from "../../modules/backup/externalStorage";
import { restorePlanExists } from "../../modules/backup/backupFiles";
import { projectDownload, scheduledBackupWorker, scheduledDownload } from "../../modules/backup/scheduledBackups";
import {
  listProjectBackupSchedules, parseProjectBackupSchedule, projectBackupHistory, projectBackupRunView, queueProjectBackupNow, retryProjectUpload,
  saveProjectBackupSchedule,
} from "../../modules/backup/projectBackupRuns";
import { startProjectRestore } from "../../modules/backup/projectBackupRestore";
import { backupRunHistory, backupRunView, queueBackupNow, retryBackupUpload } from "../../modules/backup/scheduledRuns";
import {
  BACKUP_SCOPES, backupPassphrase, currentB2Target, getBackupSettings, parseBackupSettings, saveBackupSettings,
  ScheduledBackupError,
} from "../../modules/backup/scheduledSettings";
import {
  listProjectBackupSettings, parseProjectBackupSettings, POSTGRES_DUMP_COMMAND, ProjectBackupSettingsError, saveProjectBackupSettings,
} from "../../modules/backup/projectBackupSettings";
import { auditLog, logger } from "../../shared/logger";

const router = Router();
router.use(requireAuth);
const runInput = z.object({ scope: z.enum(BACKUP_SCOPES), acknowledgeDowntime: z.boolean().optional() }).strict();
const restoreInput = z.object({ name: z.string().max(200) }).strict();

function projectIdOf(value: string): number {
  const projectId = Number(value);
  if (!Number.isSafeInteger(projectId) || projectId <= 0) throw new ScheduledBackupError(404, "The project does not exist.");
  return projectId;
}

/** Streams a local archive. Open before retention can run: the descriptor keeps the stream readable if the name is later pruned. */
function sendArchive(res: Response, file: { path: string; name: string; size: number }): void {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is from a generated backup ID, within the backup directory.
  const fd = fs.openSync(file.path, "r");
  res.setHeader("content-type", "application/octet-stream");
  res.setHeader("content-length", String(file.size));
  res.setHeader("content-disposition", `attachment; filename="${file.name}"`);
  res.setHeader("cache-control", "no-store");
  const fileStream = fs.createReadStream("", { fd });
  res.once("close", () => fileStream.destroy());
  fileStream.on("error", () => res.destroy()).pipe(res);
}

function fail(res: Response, error: unknown): void {
  if (error instanceof ScheduledBackupError || error instanceof ProjectBackupSettingsError) { res.status(error.status).json({ error: error.message }); return; }
  if (error instanceof B2Error) { res.status(502).json({ error: error.message }); return; }
  // Request bodies contain credentials; log only the operation failure.
  logger.error("scheduled-backup.route-failed");
  res.status(500).json({ error: "This instance could not complete the backup request." });
}

router.get("/", (_req, res) => {
  try {
    const db = getDatabase();
    res.json({ settings: getBackupSettings(db), ...backupRunHistory(db) });
  } catch (error) { fail(res, error); }
});

router.patch("/settings", (req, res) => {
  try {
    const saved = saveBackupSettings(getDatabase(), parseBackupSettings(req.body), Date.now());
    auditLog(req.user ?? "unknown", "scheduled-backup.settings", "backup", "ok");
    scheduledBackupWorker.wake();
    res.json(saved);
  } catch (error) { fail(res, error); }
});

router.get("/projects", (_req, res) => {
  try {
    res.json({ projects: listProjectBackupSettings(getDatabase()), postgresDumpCommand: POSTGRES_DUMP_COMMAND });
  } catch (error) { fail(res, error); }
});

router.put("/projects/:projectId", (req, res) => {
  try {
    const projectId = Number(req.params.projectId);
    if (!Number.isSafeInteger(projectId) || projectId <= 0) throw new ProjectBackupSettingsError(404, "The project does not exist.");
    const saved = saveProjectBackupSettings(getDatabase(), projectId, parseProjectBackupSettings(req.body));
    auditLog(req.user ?? "unknown", "scheduled-backup.project-copy-mode", String(projectId), "ok", { copyMode: saved.copyMode });
    res.json(saved);
  } catch (error) { fail(res, error); }
});

router.get("/project-backups", (_req, res) => {
  try {
    const db = getDatabase();
    res.json({ schedules: listProjectBackupSchedules(db), runs: projectBackupHistory(db) });
  } catch (error) { fail(res, error); }
});

router.put("/projects/:projectId/schedule", (req, res) => {
  try {
    const projectId = projectIdOf(req.params.projectId);
    const saved = saveProjectBackupSchedule(getDatabase(), projectId, parseProjectBackupSchedule(req.body), Date.now());
    auditLog(req.user ?? "unknown", "project-backup.schedule", String(projectId), "ok", { enabled: saved.enabled });
    scheduledBackupWorker.wake();
    res.json(saved);
  } catch (error) { fail(res, error); }
});

router.post("/projects/:projectId/run", (req, res) => {
  try {
    const projectId = projectIdOf(req.params.projectId);
    if (restorePlanExists()) throw new ScheduledBackupError(409, "A restore is in progress.");
    const run = queueProjectBackupNow(getDatabase(), projectId, Date.now());
    auditLog(req.user ?? "unknown", "project-backup.run-now", run.id, "ok", { projectId });
    scheduledBackupWorker.wake();
    res.status(202).json(projectBackupRunView(run));
  } catch (error) { fail(res, error); }
});

router.post("/project-runs/:id/retry-upload", (req, res) => {
  try {
    const db = getDatabase();
    if (!currentB2Target(db)) throw new ScheduledBackupError(409, "Enable automatic uploads to retry this archive.");
    retryProjectUpload(db, req.params.id);
    auditLog(req.user ?? "unknown", "project-backup.retry-upload", req.params.id, "ok");
    scheduledBackupWorker.wake();
    res.status(202).json({ ok: true });
  } catch (error) { fail(res, error); }
});

router.get("/project-runs/:id/download", (req, res) => {
  try {
    const file = projectDownload(getDatabase(), req.params.id);
    if (!file) throw new ScheduledBackupError(404, "That local archive is unavailable.");
    auditLog(req.user ?? "unknown", "project-backup.download", req.params.id, "ok");
    sendArchive(res, file);
  } catch (error) { fail(res, error); }
});

router.post("/project-runs/:id/restore", (req, res) => {
  try {
    const parsed = restoreInput.safeParse(req.body);
    if (!parsed.success) throw new ScheduledBackupError(400, "Give the restored project a name.");
    startProjectRestore(getDatabase(), req.params.id, parsed.data.name, req.user ?? "unknown");
    res.status(202).json({ ok: true });
  } catch (error) { fail(res, error); }
});

router.post("/b2/test", async (_req, res) => {
  try {
    await testExternalBackupStorage(getDatabase(), BACKUP_PROVIDER);
    res.json({ ok: true });
  } catch (error) { fail(res, error); }
});

router.post("/run", (req, res) => {
  try {
    const parsed = runInput.safeParse(req.body);
    if (!parsed.success) throw new ScheduledBackupError(400, "Choose a backup scope.");
    const { scope } = parsed.data;
    if (restorePlanExists()) throw new ScheduledBackupError(409, "A restore is in progress.");
    const db = getDatabase();
    backupPassphrase(db);
    const run = queueBackupNow(db, scope, Date.now());
    auditLog(req.user ?? "unknown", "scheduled-backup.run-now", run.id, "ok", { scope });
    scheduledBackupWorker.wake();
    res.status(202).json(backupRunView(run));
  } catch (error) { fail(res, error); }
});

router.post("/:id/retry-upload", (req, res) => {
  try {
    const db = getDatabase();
    if (!currentB2Target(db)) throw new ScheduledBackupError(409, "Enable automatic uploads to retry this archive.");
    retryBackupUpload(db, req.params.id);
    auditLog(req.user ?? "unknown", "scheduled-backup.retry-upload", req.params.id, "ok");
    scheduledBackupWorker.wake();
    res.status(202).json({ ok: true });
  } catch (error) { fail(res, error); }
});

router.get("/:id/download", (req, res) => {
  try {
    const file = scheduledDownload(getDatabase(), req.params.id);
    if (!file) throw new ScheduledBackupError(404, "That local archive is unavailable.");
    auditLog(req.user ?? "unknown", "scheduled-backup.download", req.params.id, "ok");
    sendArchive(res, file);
  } catch (error) { fail(res, error); }
});

export default router;
