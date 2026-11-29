import Database from "better-sqlite3";
import { workerData } from "node:worker_threads";
import { config } from "../../config/env";
import { createBackup } from "./export";

const { file, passphrase } = workerData as { file: string; passphrase: string };
const db = new Database(config.sqlitePath, { fileMustExist: true, timeout: 15_000 });
try {
  db.pragma("foreign_keys = ON");
  createBackup({ level: 2, outPath: file, passphrase, db });
} finally {
  db.close();
}
