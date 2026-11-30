import Database from "better-sqlite3";
import path from "node:path";
import { workerData } from "node:worker_threads";
import { config } from "../../config/env";
import { createBackup } from "./export";
import { backupWriteGuard, ensureBackupSpaceSync } from "./backupFiles";

const { file, passphrase } = workerData as { file: string; passphrase: string };
const db = new Database(config.sqlitePath, { fileMustExist: true, timeout: 15_000 });
try {
  db.pragma("foreign_keys = ON");
  const dir = path.dirname(file);
  createBackup({ level: 2, outPath: file, passphrase, db, checkWrite: backupWriteGuard(dir),
    checkSnapshotSpace: (bytes) => ensureBackupSpaceSync(dir, bytes) });
} finally {
  db.close();
}
