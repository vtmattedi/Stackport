import fs from "fs";
import { pipeline } from "node:stream/promises";
import { Router, type Request, type Response } from "express";
import { getDatabase } from "../../config/database";
import { auditLog, logger } from "../../shared/logger";
import { requireAuth } from "../../modules/identity/middleware/session";
import { FullBackupError, cancelFullBackup, deleteFullBackup, fullBackupFile, getFullBackup, listFullBackups, startFullBackup } from "../../modules/backup/fullBackup";
import { RestoreError, cancelRestore, confirmFull, finishProjects, inspectFull, receiveUpload, restoreStatus } from "../../modules/backup/fullRestore";
import { externalBackupStorage, testExternalBackupStorage } from "../../modules/backup/externalStorage";
import { StorageProviderError } from "../../modules/backup/storageProvider";
import { scheduledDownload } from "../../modules/backup/scheduledBackups";
import { backupRunHistory } from "../../modules/backup/scheduledRuns";
import { ScheduledBackupError } from "../../modules/backup/scheduledSettings";

/** A full backup of this instance (settings, secrets and every project's data) to download, and a full restore from an uploaded one. The admin's session only: a paired
 *  controller has no rule for these paths, so the control channel's default-deny never reaches them. */
const router = Router();

function fail(res: Response, error: unknown): void {
  if (error instanceof FullBackupError || error instanceof RestoreError) { res.status(error.status).json({ error: error.message, code: error.code }); return; }
  if (error instanceof ScheduledBackupError || error instanceof StorageProviderError) {
    res.status(error instanceof ScheduledBackupError ? error.status : 502).json({ error: error.message }); return;
  }
  logger.error({ error: error instanceof Error ? error.message : String(error) }, "full-backup.route-failed");
  res.status(500).json({ error: "This instance could not complete the request.", code: "internal" });
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

// ── a full backup of this instance ─────────────────────────────────────────
router.get("/full", requireAuth, (_req, res) => { res.json({ backups: listFullBackups() }); });
router.post("/full", requireAuth, async (req: Request, res: Response) => {
  try { const started = await startFullBackup(text(req.body?.passphrase)); res.status(202).json(started); } catch (error) { fail(res, error); }
});
router.get("/full/:id", requireAuth, (req: Request<{ id: string }>, res: Response) => {
  const found = getFullBackup(req.params.id);
  if (!found) { res.status(404).json({ error: "Backup not found." }); return; }
  res.json(found);
});
router.get("/full/:id/download", requireAuth, (req: Request<{ id: string }>, res: Response) => {
  const file = fullBackupFile(req.params.id);
  if (!file) { res.status(404).json({ error: "That backup is not available (it is kept for 24 hours)." }); return; }
  auditLog(req.user ?? "unknown", "full-backup.download", file.name, "ok");
  res.setHeader("content-type", "application/octet-stream");
  res.setHeader("content-length", String(file.size));
  res.setHeader("content-disposition", `attachment; filename="${file.name}"`);
  res.setHeader("cache-control", "no-store");
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from fullBackupFile: a name Stackport generated, inside its own backups directory.
  fs.createReadStream(file.path).on("error", () => res.destroy()).pipe(res);
});
router.delete("/full/:id", requireAuth, (req: Request<{ id: string }>, res: Response) => {
  if (!getFullBackup(req.params.id)) { res.status(404).json({ error: "Backup not found." }); return; }
  if (!deleteFullBackup(req.params.id)) { res.status(409).json({ error: "The backup is still running or is awaiting cleanup or project recovery." }); return; }
  res.json({ ok: true });
});

router.post("/full/:id/cancel", requireAuth, (req: Request<{ id: string }>, res) => {
  if (!cancelFullBackup(req.params.id)) { res.status(409).json({ error: "This backup is no longer running." }); return; }
  res.status(202).json({ ok: true });
});

// ── restore a full backup on this instance ─────────────────────────────────
router.get("/restore", requireAuth, async (_req, res) => {
  try { res.json(await restoreStatus()); } catch (error) { fail(res, error); }
});
router.get("/restore/sources", requireAuth, (_req, res) => {
  const full = listFullBackups().filter((backup) => backup.state === "done" && fullBackupFile(backup.id))
    .map((backup) => ({ id: backup.id, kind: "manual", scope: "full", createdAt: Date.parse(backup.createdAt), size: backup.size }));
  const scheduled = backupRunHistory(getDatabase()).runs.filter((backup) => backup.localAvailable && scheduledDownload(getDatabase(), backup.id))
    .map((backup) => ({ id: backup.id, kind: "scheduled", scope: backup.scope, createdAt: backup.createdAt, size: backup.size }));
  res.json([...full, ...scheduled].sort((a, b) => b.createdAt - a.createdAt));
});
router.post("/restore/local", requireAuth, async (req, res) => {
  const id = text(req.body?.id);
  const file = req.body?.kind === "manual" ? fullBackupFile(id) : req.body?.kind === "scheduled" ? scheduledDownload(getDatabase(), id) : null;
  if (!file) { res.status(404).json({ error: "The local backup is unavailable." }); return; }
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- both lookups return a validated local backup path.
  const stream = fs.createReadStream(file.path);
  try { res.json(await receiveUpload(stream, file.size)); }
  catch (error) { fail(res, error); }
  finally { stream.destroy(); }
});
router.get("/external/:provider/objects", requireAuth, async (req: Request<{ provider: string }>, res) => {
  try {
    const storage = externalBackupStorage(getDatabase(), req.params.provider, { expectedRevision: req.query.revision });
    res.set("Cache-Control", "no-store").json(await storage.list(text(req.query.cursor).slice(0, 4096) || undefined));
  }
  catch (error) { fail(res, error); }
});
router.post("/external/:provider/test", requireAuth, async (req: Request<{ provider: string }>, res) => {
  try {
    const verified = await testExternalBackupStorage(getDatabase(), req.params.provider, req.body?.destination);
    res.json({ ok: true, verified });
  } catch (error) { fail(res, error); }
});
router.get("/external/:provider/download", requireAuth, async (req: Request<{ provider: string }>, res) => {
  const controller = new AbortController();
  res.once("close", () => controller.abort());
  try {
    const storage = externalBackupStorage(getDatabase(), req.params.provider, { expectedRevision: req.query.revision });
    const archive = await storage.download(text(req.query.key), controller.signal);
    try {
      res.set("Cache-Control", "no-store").attachment(archive.name).type("application/octet-stream");
      if (archive.size !== null) res.set("Content-Length", String(archive.size));
      await pipeline(archive.stream, res);
    } finally { archive.close(); }
  } catch (error) { if (!res.headersSent && !res.destroyed) fail(res, error); }
});
router.post("/restore/external/:provider", requireAuth, async (req: Request<{ provider: string }>, res) => {
  const controller = new AbortController();
  res.once("close", () => controller.abort());
  try {
    const storage = externalBackupStorage(getDatabase(), req.params.provider, { expectedRevision: req.body?.revision });
    const archive = await storage.download(text(req.body?.key), controller.signal);
    try { res.json(await receiveUpload(archive.stream, archive.size)); }
    finally { archive.close(); }
  } catch (error) { if (!res.destroyed) fail(res, error); }
});
router.put("/restore/upload", requireAuth, async (req: Request, res: Response) => {
  try {
    const length = Number(req.get("content-length"));
    const result = await receiveUpload(req, Number.isFinite(length) && length > 0 ? length : null);
    auditLog(req.user ?? "unknown", "full-restore.upload", "backup", "ok", { size: result.size });
    res.json(result);
  } catch (error) { fail(res, error); }
});
router.post("/restore/inspect", requireAuth, async (req: Request, res: Response) => {
  try { res.json(await inspectFull(text(req.body?.passphrase))); } catch (error) { fail(res, error); }
});
router.post("/restore/confirm", requireAuth, async (req: Request, res: Response) => {
  try { res.status(202).json(await confirmFull({ previewId: text(req.body?.previewId), passphrase: text(req.body?.passphrase), mode: text(req.body?.mode) as "recover" | "clone", confirm: text(req.body?.confirm) })); } catch (error) { fail(res, error); }
});
router.post("/restore/projects", requireAuth, async (req: Request, res: Response) => {
  try { res.status(202).json(await finishProjects(text(req.body?.passphrase))); } catch (error) { fail(res, error); }
});
router.delete("/restore", requireAuth, (_req, res) => {
  try { cancelRestore(); res.json({ ok: true }); } catch (error) { fail(res, error); }
});

export default router;
