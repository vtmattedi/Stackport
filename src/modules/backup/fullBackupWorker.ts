import Database from "better-sqlite3";
import path from "node:path";
import { ArchiveWriter } from "./archive";
import { backupWriteGuard, ensureBackupSpaceSync } from "./backupFiles";
import type { FullBackupWork, ProjectBackupPart } from "./backupWorkers";
import { createBackup } from "./export";
import { exportProject } from "./projectArchive";
import { DockerVolumeEngine } from "./volumeEngine";

async function run(work: FullBackupWork): Promise<ProjectBackupPart | null> {
  const dir = path.dirname(work.file);
  const checkWrite = work.guard ? backupWriteGuard(dir) : undefined;
  if (work.kind === "seal") {
    const writer = new ArchiveWriter(work.file, work.passphrase, checkWrite);
    try {
      writer.addBuffer("full.json", Buffer.from(JSON.stringify(work.manifest)));
      writer.addFile(work.manifest.instance.name, work.instancePath);
      for (const part of work.manifest.projects) writer.addFile(part.name, path.join(work.dir, path.basename(part.name)));
      writer.finish();
    } catch (error) { writer.abort(); throw error; }
    return null;
  }
  const db = new Database(work.database, { fileMustExist: true, timeout: 15_000 });
  try {
    db.pragma("foreign_keys = ON");
    if (work.kind === "instance") {
      createBackup({ level: 1, outPath: work.file, passphrase: work.passphrase, db, checkWrite, scriptsDir: work.scriptsDir, deployRoot: work.deployRoot,
        checkSnapshotSpace: work.guard ? (bytes) => ensureBackupSpaceSync(dir, bytes) : undefined });
      return null;
    } else {
      const engine = new DockerVolumeEngine(work.image, work.operation);
      const freezeIds = work.freezeIds ?? [];
      const online = work.copy === "verified" || work.copy === "live";
      const part = await exportProject({
        projectId: work.projectId, outPath: work.file, passphrase: work.passphrase, db, engine, roots: work.roots, deployRoot: work.deployRoot,
        mountedVolumes: work.mountedVolumes, allowRunning: online, verifyOnlineCopy: online, acceptOnlineChanges: work.copy === "live", checkWrite,
        // The control plane recorded these containers before this worker started, so a crash here still resumes them.
        snapshot: work.copy === "snapshot" ? { freeze: () => engine.pauseContainers(freezeIds), thaw: () => engine.unpauseContainers(freezeIds) } : undefined,
      });
      return { digest: part.digest, hostnames: part.hostnames, onlineCopy: part.onlineCopy, onlineChangesAccepted: part.onlineChangesAccepted,
        snapshotCopy: part.snapshotCopy, snapshotPausedMs: part.snapshotPausedMs, content: { volumes: part.content.volumes } };
    }
  } finally { db.close(); }
}

function reply(message: { result: ProjectBackupPart | null } | { error: string }): void {
  process.send?.(message, () => { if (process.connected) process.disconnect?.(); });
}

// If the control plane dies, stop the worker before a restarted process reconciles its helpers.
process.once("disconnect", () => process.exit());
process.once("message", (work: FullBackupWork) => {
  void run(work).then((result) => reply({ result }), (error: unknown) => reply({ error: error instanceof Error ? error.message : String(error) }));
});
