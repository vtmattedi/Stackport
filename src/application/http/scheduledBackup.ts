import fs from "node:fs";
import { Router, type Response } from "express";
import { z } from "zod";
import { getDatabase } from "../../config/database";
import { requireAuth } from "../../modules/identity/middleware/session";
import { B2Error } from "../../modules/backup/backblaze";
import { BACKUP_PROVIDER, testExternalBackupStorage } from "../../modules/backup/externalStorage";
import { restorePlanExists } from "../../modules/backup/backupFiles";
import { scheduledBackupWorker, scheduledDownload } from "../../modules/backup/scheduledBackups";
import { backupRunHistory, backupRunView, queueBackupNow, retryBackupUpload } from "../../modules/backup/scheduledRuns";
import {
  BACKUP_SCOPES, backupPassphrase, backupSettingsInput, currentB2Target, getBackupSettings, saveBackupSettings,
  ScheduledBackupError,
} from "../../modules/backup/scheduledSettings";
import { auditLog, logger } from "../../shared/logger";

const router = Router();
router.use(requireAuth);
const runInput = z.object({ scope: z.enum(BACKUP_SCOPES), acknowledgeDowntime: z.boolean().optional() }).strict();

function fail(res: Response, error: unknown): void {
  if (error instanceof ScheduledBackupError) { res.status(error.status).json({ error: error.message }); return; }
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
    const parsed = backupSettingsInput.safeParse(req.body);
    if (!parsed.success) throw new ScheduledBackupError(400, "Check the schedule, retention, passphrase, and Backblaze B2 fields.");
    const saved = saveBackupSettings(getDatabase(), parsed.data, Date.now());
    auditLog(req.user ?? "unknown", "scheduled-backup.settings", "backup", "ok");
    scheduledBackupWorker.wake();
    res.json(saved);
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
    const { scope, acknowledgeDowntime } = parsed.data;
    if (scope === "full" && acknowledgeDowntime !== true) throw new ScheduledBackupError(400, "Confirm that running projects will be stopped during the backup.");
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
    // Open before retention can run. The descriptor keeps the stream readable if the name is later pruned.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is from a generated backup ID, within the backup directory.
    const fd = fs.openSync(file.path, "r");
    res.setHeader("content-type", "application/octet-stream");
    res.setHeader("content-length", String(file.size));
    res.setHeader("content-disposition", `attachment; filename="${file.name}"`);
    res.setHeader("cache-control", "no-store");
    auditLog(req.user ?? "unknown", "scheduled-backup.download", req.params.id, "ok");
    const fileStream = fs.createReadStream("", { fd });
    res.once("close", () => fileStream.destroy());
    fileStream.on("error", () => res.destroy()).pipe(res);
  } catch (error) { fail(res, error); }
});

export default router;
