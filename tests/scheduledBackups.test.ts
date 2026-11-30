import { after, afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { AddressInfo } from "node:net";
import type { Database } from "better-sqlite3";
import Sqlite from "better-sqlite3";
import app from "../src/app";
import { closeDatabase, initializeDatabase } from "../src/config/database";
import { config } from "../src/config/env";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { B2Error } from "../src/modules/backup/backblaze";
import { backupWriteGuard, scheduledBackupFile, scheduledBackupsDir } from "../src/modules/backup/backupFiles";
import { ScheduledBackupWorker, pruneScheduledBackups, scheduledDownload } from "../src/modules/backup/scheduledBackups";
import { getFullBackup, listFullBackups, startFullBackup } from "../src/modules/backup/fullBackup";
import { backupRun, claimUpload, queueBackupNow, queueDueBackup } from "../src/modules/backup/scheduledRuns";
import { b2Credentials, backupSettingsInput, getBackupSettings, nextBackupSlot, saveBackupSettings } from "../src/modules/backup/scheduledSettings";
import { encryptSecret } from "../src/shared/crypto";
import scheduleMigration from "../src/migrations/029_scheduled_backups";
import credentialMigration from "../src/migrations/030_backup_provider_credentials";
import { adoptLegacyBackupStorage, prepareLegacyBackupStorage } from "../src/modules/backup/legacyStorage";
import { stageArchive, verifyStaged } from "../src/modules/backup/restore";
import { createProject } from "../src/modules/projects/operations";

const passphrase = "scheduled-fixture-passphrase-123";
const b2 = { region: "us-west-004", bucket: "fixture-bucket", prefix: "stackport/", keyId: "fixture-key-id", applicationKey: "fixture-b2-secret" };
let db: Database;
let worker: ScheduledBackupWorker | undefined;

beforeEach(() => {
  db = initializeDatabase();
  db.exec("DELETE FROM scheduled_backup_runs; DELETE FROM backup_schedules; DELETE FROM scheduled_backup_settings; DELETE FROM full_backups; DELETE FROM projects");
});
afterEach(async () => {
  await worker?.stop();
  worker = undefined;
  closeDatabase();
});
after(() => closeDatabase());

function save(input: unknown, now = Date.now()) {
  return saveBackupSettings(db, backupSettingsInput.parse(input), now);
}

async function until(check: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 18_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}.`);
    worker?.wake();
    await delay(30);
  }
}

test("backup settings and run-now are session-only, validate downtime, and never return secrets", async () => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/backup/scheduled`;
  const token = issueAuthToken("admin");
  const call = (route: string, method = "GET", body?: unknown) => fetch(base + route, {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-requested-with": "stackport" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  try {
    assert.equal((await fetch(base)).status, 401);
    assert.equal((await call("/run", "POST", { scope: "configuration" })).status, 400);
    const patch = await call("/settings", "PATCH", { passphrase, b2, configuration: { enabled: true, timeUtc: "02:00", keepCount: 7 } });
    assert.equal(patch.status, 200);
    const state = await call("");
    assert.equal(state.status, 200);
    const body = await state.text();
    assert.ok(!body.includes(passphrase));
    assert.ok(!body.includes(b2.applicationKey));
    assert.match(body, /"passphraseConfigured":true/);
    assert.equal(getBackupSettings(db).b2?.prefix, "stackport");
    const stored = db.prepare("SELECT passphrase_enc, b2_key_enc FROM scheduled_backup_settings").get() as Record<string, string>;
    assert.ok(!JSON.stringify(stored).includes(passphrase));
    assert.ok(!JSON.stringify(stored).includes(b2.applicationKey));
    assert.equal((await call("/run", "POST", { scope: "full" })).status, 400);
    assert.equal((await call("/run", "POST", { scope: "configuration" })).status, 202);
    assert.equal((await call("/run", "POST", { scope: "configuration" })).status, 409);
    assert.equal((await call("/settings", "PATCH", { passphrase: "another-fixture-secret" })).status, 409);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("scheduler coalesces missed daily slots and observes a full backup's UTC window", () => {
  const start = Date.parse("2026-11-23T01:00:00Z");
  assert.equal(nextBackupSlot(start, "02:00", null), Date.parse("2026-11-23T02:00:00Z"));
  assert.throws(() => save({ passphrase, full: { enabled: true, timeUtc: "03:00", weekday: 0, keepCount: 2, windowMinutes: 60, acknowledgeDowntime: false } }, start),
    /acknowledge/i);
  assert.equal(getBackupSettings(db).passphraseConfigured, false, "a rejected save rolls back the passphrase too");
  save({
    passphrase, configuration: { enabled: true, timeUtc: "02:00", keepCount: 7 },
    full: { enabled: true, timeUtc: "03:00", weekday: 0, keepCount: 2, windowMinutes: 60, acknowledgeDowntime: true },
  }, start);
  const resumed = Date.parse("2026-11-29T09:00:00Z");
  const daily = queueDueBackup(db, resumed);
  assert.equal(daily?.scope, "configuration");
  assert.equal(daily?.scheduled_for, Date.parse("2026-11-29T02:00:00Z"));
  assert.equal(queueDueBackup(db, resumed), null);
  db.prepare("UPDATE scheduled_backup_runs SET archive_state = 'done' WHERE id = ?").run(daily?.id);
  const weekly = queueDueBackup(db, resumed);
  assert.equal(weekly?.scope, "full");
  assert.equal(weekly?.archive_state, "missed");
  assert.equal(weekly?.window_ends_at, Date.parse("2026-11-29T04:00:00Z"));
  assert.equal(queueDueBackup(db, resumed), null);
});

test("disabling a schedule cancels an automatic run before it can start", () => {
  const now = Date.parse("2026-11-23T01:00:00Z");
  const configuration = { enabled: true, timeUtc: "02:00", keepCount: 7 };
  save({ passphrase, configuration }, now);
  const queued = queueDueBackup(db, now + 3_600_000);
  assert.ok(queued);
  save({ configuration: { ...configuration, enabled: false } }, now + 3_600_100);
  assert.equal(backupRun(db, queued.id)?.archive_state, "canceled");
  const runNow = queueBackupNow(db, "configuration", now + 3_600_200);
  save({ configuration: { ...configuration, enabled: false } }, now + 3_600_300);
  assert.equal(backupRun(db, runNow.id)?.archive_state, "queued");
});

test("a real local archive is verified before B2 upload and is reused on retry", async () => {
  const project = createProject({ name: "Scheduled fixture", sourceType: "upload" });
  save({ passphrase, b2 });
  const run = queueBackupNow(db, "configuration", Date.now());
  await assert.rejects(startFullBackup(passphrase, db), /scheduled backup/i);
  const uploads: { key: string; sha256: string; file: string }[] = [];
  let now = Date.now();
  worker = new ScheduledBackupWorker(async (settings, archive) => {
    assert.equal(settings.applicationKey, b2.applicationKey);
    uploads.push({ key: archive.key, sha256: archive.sha256, file: archive.file });
    if (uploads.length === 1) throw new B2Error("Temporary B2 failure.", true);
  }, () => now);
  worker.start();
  await until(() => {
    const latest = backupRun(db, run.id)!;
    assert.notEqual(latest.archive_state, "failed", latest.archive_error ?? undefined);
    return latest.upload_state === "retrying";
  }, "the first upload retry");
  const local = scheduledDownload(db, run.id);
  assert.ok(local);
  const staged = stageArchive(local.path, passphrase, path.join(path.dirname(config.sqlitePath), "verified-configuration"));
  assert.equal(staged.manifest.level, 2);
  assert.equal(staged.manifest.tables.projects, 1);
  assert.equal(staged.manifest.tables.credentials, 0, "offsite credentials must be configured independently on the recovery destination");
  for (const table of ["scheduled_backup_settings", "backup_schedules", "scheduled_backup_runs"]) assert.equal(staged.manifest.tables[table], 0);
  assert.equal(verifyStaged(staged).filter((finding) => finding.level === "error").length, 0);
  assert.ok(project.id);
  now += 60_001;
  await until(() => backupRun(db, run.id)?.upload_state === "done", "the retried upload");
  assert.equal(uploads.length, 2);
  assert.deepEqual(uploads[0], uploads[1]);
  assert.match(uploads[0].key, /stackport\/.+\/configuration\/stackport-configuration-.+\.spbackup$/);
  assert.equal(backupRun(db, run.id)?.upload_attempts, 2);
  await worker.stop();
  db.prepare("UPDATE scheduled_backup_runs SET upload_state = 'uploading', uploaded_at = NULL WHERE id = ?").run(run.id);
  worker.start();
  await until(() => backupRun(db, run.id)?.upload_state === "done", "upload reconciliation after restart");
  assert.deepEqual(uploads[2], uploads[0]);
  assert.equal(getFullBackup(run.id, db), null);
  assert.deepEqual(listFullBackups(db), []);
});

test("retention preserves the latest copy and pins an older archive waiting for upload", () => {
  save({ passphrase, configuration: { enabled: false, timeUtc: "02:00", keepCount: 1 } });
  fs.mkdirSync(scheduledBackupsDir(), { recursive: true });
  const make = (time: number, upload: string) => {
    const run = queueBackupNow(db, "configuration", time);
    fs.writeFileSync(scheduledBackupFile(run.scope, run.id), "archive fixture");
    db.prepare("UPDATE scheduled_backup_runs SET archive_state = 'done', size = 15, finished_at = ?, upload_state = ? WHERE id = ?").run(time, upload, run.id);
    return run;
  };
  const pinned = make(10, "pending");
  const old = make(20, "disabled");
  const newest = make(30, "disabled");
  const truncated = make(35, "disabled");
  fs.truncateSync(scheduledBackupFile(truncated.scope, truncated.id), 1);
  pruneScheduledBackups(db, 40);
  assert.equal(backupRun(db, old.id)?.pruned_at, 40);
  assert.equal(backupRun(db, truncated.id)?.pruned_at, 40);
  assert.ok(!fs.existsSync(scheduledBackupFile(old.scope, old.id)));
  assert.ok(fs.existsSync(scheduledBackupFile(pinned.scope, pinned.id)));
  assert.ok(fs.existsSync(scheduledBackupFile(newest.scope, newest.id)));
});

test("disconnecting B2 aborts the active transfer and keeps its local archive available", async () => {
  save({ passphrase, b2 });
  const run = queueBackupNow(db, "configuration", Date.now());
  let signal: AbortSignal | undefined;
  worker = new ScheduledBackupWorker(async (_settings, _archive, uploadSignal) => {
    signal = uploadSignal;
    // Even a transport that resolves after cancellation must not report success.
    await new Promise<void>((resolve) => uploadSignal.addEventListener("abort", () => resolve(), { once: true }));
  });
  worker.start();
  await until(() => !!signal || backupRun(db, run.id)?.archive_state === "failed", "upload to start");
  assert.ok(signal, backupRun(db, run.id)?.archive_error ?? undefined);
  save({ configuration: { enabled: false, timeUtc: "02:00", keepCount: 5 } });
  assert.equal(signal.aborted, false);
  save({ b2: null });
  assert.equal(signal.aborted, true);
  await until(() => backupRun(db, run.id)?.upload_state === "failed", "upload cancellation to be recorded");
  assert.match(backupRun(db, run.id)?.upload_error ?? "", /settings changed/);
  assert.ok(scheduledDownload(db, run.id));
});

test("backup writes recheck space during a copy and stop before consuming the reserve", (t) => {
  const reserve = 1024n ** 3n;
  let free = reserve + 20n * 1024n ** 2n;
  const stat = t.mock.method(fs, "statfsSync", () => ({ bavail: free, bsize: 1n }));
  const check = backupWriteGuard(scheduledBackupsDir());
  check(4 * 1024 * 1024);
  assert.equal(stat.mock.callCount(), 1);
  free = reserve;
  assert.throws(() => check(1), /not enough free space/);
  assert.equal(stat.mock.callCount(), 2);
});

test("a saved provider credential supports recovery without enabling uploads", () => {
  const result = db.prepare("INSERT INTO credentials (type, alias, username, secret_enc) VALUES ('backblaze_b2', 'read-only', ?, ?)").run(b2.keyId, encryptSecret(b2.applicationKey));
  const credentialId = Number(result.lastInsertRowid);
  const destination = { region: b2.region, bucket: b2.bucket, prefix: b2.prefix, credentialId, enabled: false };
  const settings = save({ passphrase, b2: destination });
  const revision = settings.b2?.revision ?? "";
  assert.match(revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(settings.b2, { ...destination, prefix: "stackport", revision });
  assert.equal(b2Credentials(db).applicationKey, b2.applicationKey);
  const first = queueBackupNow(db, "configuration", Date.now());
  assert.equal(first.upload_state, "disabled");
  db.prepare("DELETE FROM scheduled_backup_runs WHERE id = ?").run(first.id);
  prepareLegacyBackupStorage(db);
  assert.deepEqual(db.prepare("SELECT b2_region, b2_bucket FROM scheduled_backup_settings").get(), { b2_region: null, b2_bucket: null });
  adoptLegacyBackupStorage(db);
  assert.deepEqual(getBackupSettings(db).b2, { ...destination, prefix: "stackport", revision });
  assert.equal(save({ b2: { ...destination, enabled: true } }).b2?.revision, revision);
  const second = queueBackupNow(db, "configuration", Date.now());
  assert.equal(second.upload_state, "pending");
  assert.equal(second.remote_provider, "backblaze-b2");
  prepareLegacyBackupStorage(db);
  assert.deepEqual(db.prepare("SELECT b2_key_id, b2_key_enc FROM scheduled_backup_settings").get(),
    { b2_key_id: b2.keyId, b2_key_enc: db.prepare("SELECT secret_enc FROM credentials WHERE id = ?").pluck().get(credentialId) });
  assert.deepEqual(db.prepare("SELECT remote_region, remote_bucket, remote_prefix FROM scheduled_backup_runs WHERE id = ?").get(second.id),
    { remote_region: b2.region, remote_bucket: b2.bucket, remote_prefix: "stackport" });
  adoptLegacyBackupStorage(db);
  assert.equal(getBackupSettings(db).b2?.credentialId, credentialId);
  assert.deepEqual(db.prepare("SELECT b2_key_id, b2_key_enc FROM scheduled_backup_settings").get(), { b2_key_id: null, b2_key_enc: null });

  db.prepare("UPDATE scheduled_backup_runs SET archive_state = 'done' WHERE id = ?").run(second.id);
  assert.equal(claimUpload(db, Date.now())?.id, second.id);
  assert.equal(db.prepare("SELECT b2_key_enc FROM scheduled_backup_settings").pluck().get(), null);
  db.prepare("UPDATE scheduled_backup_runs SET upload_state = 'pending' WHERE id = ?").run(second.id);
  // 1.5.0 can roll back before the host bridge exists. Its claim only advances attempts.
  db.prepare("UPDATE scheduled_backup_runs SET upload_state = 'uploading', upload_attempts = upload_attempts + 1, upload_retry_at = NULL WHERE id = ?").run(second.id);
  assert.equal(db.prepare("SELECT b2_key_id FROM scheduled_backup_settings").pluck().get(), b2.keyId);
  adoptLegacyBackupStorage(db);
  assert.equal(db.prepare("SELECT b2_key_enc FROM scheduled_backup_settings").pluck().get(), null);
});

test("scheduled archive scrubbing detaches old Backblaze credential references", async () => {
  save({ passphrase, b2 });
  const credentialId = getBackupSettings(db).b2!.credentialId;
  assert.throws(() => createProject({ name: "Invalid B2 project", sourceType: "github", githubRepo: "fixture/project", credentialId }), /Credential not found/);
  db.prepare("INSERT INTO projects (name, source_type, credential_id) VALUES ('Legacy B2 project', 'github', ?)").run(credentialId);
  const run = queueBackupNow(db, "configuration", Date.now());
  worker = new ScheduledBackupWorker(async () => {});
  worker.start();
  await until(() => {
    const latest = backupRun(db, run.id)!;
    assert.notEqual(latest.archive_state, "failed", latest.archive_error ?? undefined);
    return latest.archive_state === "done";
  }, "a configuration backup with a scrubbed credential");
  const file = scheduledDownload(db, run.id)!;
  const staged = stageArchive(file.path, passphrase, path.join(path.dirname(config.sqlitePath), "verified-b2-credential-scrub"));
  assert.ok(verifyStaged(staged).every((finding) => finding.level !== "error"));
  const snapshot = new Sqlite(path.join(staged.dir, "db.sqlite"), { readonly: true });
  try {
    assert.equal(snapshot.prepare("SELECT credential_id FROM projects WHERE name = 'Legacy B2 project'").pluck().get(), null);
    assert.equal(snapshot.prepare("SELECT COUNT(*) FROM credentials WHERE type = 'backblaze_b2'").pluck().get(), 0);
  } finally { snapshot.close(); }
});

test("migrating an existing Backblaze connection moves its key out of scheduled settings and retains the destination", () => {
  const legacy = new Sqlite(":memory:");
  try {
    legacy.exec("CREATE TABLE full_backups (id TEXT); CREATE TABLE credentials (id INTEGER PRIMARY KEY, type TEXT, alias TEXT, username TEXT, secret_enc TEXT, created_at TEXT, updated_at TEXT)");
    scheduleMigration.up(legacy);
    const ciphertext = encryptSecret(b2.applicationKey);
    legacy.prepare("UPDATE scheduled_backup_settings SET b2_region = ?, b2_bucket = ?, b2_prefix = ?, b2_key_id = ?, b2_key_enc = ?")
      .run(b2.region, b2.bucket, "stackport", b2.keyId, ciphertext);
    credentialMigration.up(legacy);
    credentialMigration.up(legacy);
    const view = getBackupSettings(legacy);
    assert.equal(view.b2?.enabled, true);
    assert.equal(b2Credentials(legacy).applicationKey, b2.applicationKey);
    assert.deepEqual(legacy.prepare("SELECT b2_key_id, b2_key_enc FROM scheduled_backup_settings").get(), { b2_key_id: null, b2_key_enc: null });
    assert.deepEqual(legacy.prepare("SELECT type, secret_enc FROM credentials").get(), { type: "backblaze_b2", secret_enc: ciphertext });
  } finally { legacy.close(); }
});
