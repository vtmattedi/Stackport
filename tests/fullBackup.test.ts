import { after, afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { currentVolumeRoots, managedVolumesRoot } from "../src/modules/deployments/compose/managedVolumes";
import { backupsDir, cancelFullBackup, deleteFullBackup, fullBackupFile, fullDeps, getFullBackup, reconcileFullBackups, startFullBackup, stopFullBackups } from "../src/modules/backup/fullBackup";
import { cancelRestore, confirmFull, finishProjects, inspectFull, readPlan, receiveUpload, restoreDeps, restoreStatus } from "../src/modules/backup/fullRestore";
import type { FullBackupVolumeEngine, MountedVolume, SnapshotHooks, SnapshotResult, VolumeSource } from "../src/modules/backup/volumeEngine";
import { listProjectEnvFiles, sealEnvVariables } from "../src/modules/projects/envFiles";
import { createInstance, listInstanceViews } from "../src/modules/projects/instanceLifecycle";
import { requireInstance } from "../src/modules/projects/operations";
import { legacyRow } from "./helpers/instances";
import { slugify } from "../src/modules/projects/workspace";
import { legacyProjectInsert, updateProject } from "./helpers/instances";
import { addManagedDomain } from "../src/modules/ingress/managedDomains";
import { expectedComposeProjectName } from "../src/modules/projects/workspace";
import { getInstance } from "../src/modules/projects/instances";
import { closeDatabase } from "../src/config/database";
import { config } from "../src/config/env";
import { restoreBackup } from "../src/modules/backup/restore";
import { createBackup } from "../src/modules/backup/export";
import { scheduledBackupFile } from "../src/modules/backup/backupFiles";
import { ScheduledBackupWorker } from "../src/modules/backup/scheduledBackups";
import { backupRun, queueBackupNow } from "../src/modules/backup/scheduledRuns";
import { projectBackupRun, queueProjectBackupNow } from "../src/modules/backup/projectBackupRuns";
import { projectRestoreDeps, projectRestoresIdle, startProjectRestore } from "../src/modules/backup/projectBackupRestore";
import { projectDownload } from "../src/modules/backup/scheduledBackups";
import { isProjectBackupKey } from "../src/modules/backup/backblaze";
import { saveBackupSettings } from "../src/modules/backup/scheduledSettings";
import { setInstanceName } from "../src/modules/backup/instance";
import { DUMP_DIRECTORY, saveProjectBackupSettings } from "../src/modules/backup/projectBackupSettings";
import { actionRegistry, projectRepoKey } from "../src/modules/actions/registry";
import { emitProjectDeploy } from "../src/application/realtime";

/** Docker, in memory: what runs, and the volumes' files. A tar is the JSON of the files, the tree digest a hash of it. */
class FakeDocker implements FullBackupVolumeEngine {
  running = new Set<string>();
  paused = new Set<string>();
  /** Every pause and resume, in order. */
  pauses: string[] = [];
  volumes = new Map<string, Record<string, string>>();
  private key = (s: VolumeSource): string => (s.kind === "named" ? `named:${s.name}` : `bind:${s.hostPath}`);
  async runningContainers(composeProject?: string): Promise<string[]> { return composeProject && this.running.has(composeProject) ? ["web-1"] : []; }
  async runningContainerIds(composeProject: string): Promise<string[]> { return this.running.has(composeProject) ? [composeProject] : []; }
  async stopContainers(ids: string[]): Promise<void> { for (const id of ids) this.running.delete(id); }
  async startContainers(ids: string[]): Promise<void> { for (const id of ids) this.running.add(id); }
  async mountedVolumes(): Promise<MountedVolume[]> { return []; }
  async unpausedContainerIds(composeProject: string): Promise<string[]> { return (await this.runningContainerIds(composeProject)).filter((id) => !this.paused.has(id)); }
  async pauseContainers(ids: string[]): Promise<void> { for (const id of ids) { this.paused.add(id); this.pauses.push(`pause ${id}`); } }
  async unpauseContainers(ids: string[]): Promise<void> { for (const id of ids) if (this.paused.delete(id)) this.pauses.push(`resume ${id}`); }
  async namedVolumes(): Promise<{ name: string; key: string }[]> { return []; }
  /** Copies each volume once, while the project is paused: the real engine's live levels before the pause change nothing a test can see. */
  async snapshotTars(items: { source: VolumeSource; file: string }[], _scratch: { container: string; host: string }, hooks: SnapshotHooks, checkWrite?: (bytes: number) => void): Promise<SnapshotResult> {
    const started = Date.now();
    try {
      await hooks.freeze();
      for (const item of items) await this.exportTar(item.source, item.file, checkWrite);
    } finally { await hooks.thaw(); }
    return { trees: items.map((item) => crypto.createHash("sha256").update(fs.readFileSync(item.file)).digest("hex")), pausedMs: Date.now() - started };
  }
  async volumeExists(name: string): Promise<boolean> { return this.volumes.has(`named:${name}`); }
  async exportTar(source: VolumeSource, file: string, _checkWrite?: (bytes: number) => void, _options?: { strict?: boolean }): Promise<{ size: number; sha256: string }> {
    const body = Buffer.from(JSON.stringify(this.volumes.get(this.key(source)) ?? {}));
    fs.writeFileSync(file, body);
    return { size: body.length, sha256: crypto.createHash("sha256").update(body).digest("hex") };
  }
  async importTar(source: VolumeSource, file: string): Promise<void> { this.volumes.set(this.key(source), JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, string>); }
  async treeDigest(source: VolumeSource): Promise<string> { return crypto.createHash("sha256").update(JSON.stringify(this.volumes.get(this.key(source)) ?? {})).digest("hex"); }
  stagedTreeDigest?: FullBackupVolumeEngine["stagedTreeDigest"];
  dumpToFile?: FullBackupVolumeEngine["dumpToFile"];
  async remove(source: VolumeSource): Promise<void> { this.volumes.delete(this.key(source)); }
}

let docker: FakeDocker;
const originalFull = { ...fullDeps };
const originalRestore = { ...restoreDeps };
const originalProjectRestore = { ...projectRestoreDeps };
const PASS = "a long enough passphrase";
const originalPaths = { sqlitePath: config.sqlitePath, deployRoot: config.deployRoot, scriptsDir: config.scriptsDir };

beforeEach(async () => {
  docker = new FakeDocker();
  fullDeps.engine = async () => docker;
  fullDeps.recoverLegacy = async (id) => {
    const project = getInstance(id);
    assert.ok(project);
    // Exercise the real start guard: the previous stub accepted paused projects.
    if (project.paused) return originalFull.recoverLegacy(id);
    docker.running.add(expectedComposeProjectName(project));
    return { ok: true, output: "" };
  };
  restoreDeps.engine = async () => docker;
  projectRestoreDeps.engine = async () => docker;
  restoreDeps.publish = async () => undefined;
  restoreDeps.hostRestoreStatus = async () => ({ state: "done", output: "" });
  const { initializeDatabase, getDatabase } = await import("../src/config/database");
  initializeDatabase();
  const db = getDatabase();
  for (const table of ["project_domains", "project_env_files", "network_group_services", "tcp_exposures", "full_backups", "scheduled_backup_runs", "project_backup_runs", "project_backup_schedules", "projects"]) db.exec(`DELETE FROM ${table}`);
  db.exec("DELETE FROM sqlite_sequence");
  fs.rmSync(backupsDir(), { recursive: true, force: true });
  const volumes = path.resolve(currentVolumeRoots().containerDataRoot, "volumes");
  assert.equal(path.dirname(volumes), path.resolve(currentVolumeRoots().containerDataRoot));
  fs.rmSync(volumes, { recursive: true, force: true });
  cancelRestore();
});
afterEach(() => {
  Object.assign(fullDeps, originalFull);
  Object.assign(restoreDeps, originalRestore);
  Object.assign(projectRestoreDeps, originalProjectRestore);
  closeDatabase();
  Object.assign(config, originalPaths);
});
after(() => closeDatabase());

async function until<T>(read: () => T | null | Promise<T | null>, what: string): Promise<T> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("a scheduled full backup rejects a staged volume mismatch even when the live volume returns to its original contents", async () => {
  const { getDatabase } = await import("../src/config/database");
  const db = getDatabase();
  const id = Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type) VALUES ('Online copy', 'github')").run().lastInsertRowid);
  saveProjectBackupSettings(db, id, { copyMode: "verified" });
  const roots = currentVolumeRoots();
  fs.mkdirSync(`${roots.containerDataRoot}/volumes/${id}`, { recursive: true });
  const bind = `bind:${managedVolumesRoot(roots, id).host}`;
  docker.volumes.set(bind, { "database": "before" });
  const composeName = expectedComposeProjectName({ composeName: `${id}-${slugify("Online copy")}` });
  docker.running.add(composeName);
  docker.stopContainers = async () => assert.fail("Scheduled backups must keep production online");
  docker.importTar = async () => assert.fail("Verification must not create a second volume");
  docker.stagedTreeDigest = async (target, file, checkWrite) => {
    assert.equal(target.kind, "bind");
    const staged = fs.readFileSync(file);
    checkWrite(staged.length);
    assert.equal(JSON.parse(staged.toString()).database, "changed during capture");
    return crypto.createHash("sha256").update(staged).digest("hex");
  };
  const exportTar = docker.exportTar.bind(docker);
  let strict: boolean | undefined;
  docker.exportTar = async (source, file, checkWrite, options) => {
    strict = options?.strict;
    docker.volumes.set(bind, { "database": "changed during capture" });
    const archived = await exportTar(source, file, checkWrite, options);
    docker.volumes.set(bind, { "database": "before" });
    return archived;
  };
  saveBackupSettings(db, { passphrase: PASS, b2: { region: "us-west-004", bucket: "fixture-bucket", prefix: "backup", keyId: "test-id", applicationKey: "test-key" } }, Date.now());
  const job = queueBackupNow(db, "full", Date.now());
  const uploads: string[] = [];
  const worker = new ScheduledBackupWorker(async (_settings, archive) => { uploads.push(archive.key); });
  try {
    worker.start();
    const finished = await until(() => {
      worker.wake();
      const state = backupRun(db, job.id);
      assert.notEqual(state?.archive_state, "failed", state?.archive_error ?? undefined);
      return state?.upload_state === "done" ? state : null;
    }, "the online backup");
    assert.equal(strict, true);
    // The project is left out rather than archived with data that changed, and the rest of the backup still goes offsite.
    assert.match(finished.archive_warning ?? "", /Online copy.*changed during the online copy/);
    assert.equal(uploads.length, 1);
    assert.equal(fs.existsSync(scheduledBackupFile("full", job.id)), true);
    assert.deepEqual([...docker.running], [composeName]);
  } finally { await worker.stop(); }
});

async function scheduledRun(db: Parameters<typeof startFullBackup>[1]) {
  const job = await startFullBackup(PASS, db, { id: crypto.randomUUID(), windowEndsAt: null });
  try {
    return await until(() => {
      const progress = getFullBackup(job.id, db);
      return progress?.state !== "running" ? progress : null;
    }, "the scheduled backup");
  } finally { await stopFullBackups(); }
}

async function runningProject(name: string) {
  const { getDatabase } = await import("../src/config/database");
  {
    const db = getDatabase();
    const id = Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type) VALUES (?, 'github')").run(name).lastInsertRowid);
    const roots = currentVolumeRoots();
    fs.mkdirSync(`${roots.containerDataRoot}/volumes/${id}`, { recursive: true });
    const bind = `bind:${managedVolumesRoot(roots, id).host}`;
    docker.volumes.set(bind, { database: "before" });
    const composeName = expectedComposeProjectName({ composeName: `${id}-${slugify(name)}` });
    docker.running.add(composeName);
    return { db, id, bind, composeName };
  }
}

test("a scheduled backup in live mode keeps changes made during the copy and records what it archived", async () => {
  const { db, id, bind, composeName } = await runningProject("Broker");
  saveProjectBackupSettings(db, id, { copyMode: "live" });
  docker.stopContainers = async () => assert.fail("Live mode keeps the project running");
  const staged: string[] = [];
  docker.stagedTreeDigest = async (_target, file, checkWrite) => {
    const body = fs.readFileSync(file);
    checkWrite(body.length);
    staged.push(body.toString());
    return crypto.createHash("sha256").update(body).digest("hex");
  };
  const exportTar = docker.exportTar.bind(docker);
  let strict: boolean | undefined;
  docker.exportTar = async (source, file, checkWrite, options) => {
    strict = options?.strict;
    docker.volumes.set(bind, { database: "changed during capture" });
    const archived = await exportTar(source, file, checkWrite, options);
    docker.volumes.set(bind, { database: "changed again" });
    return archived;
  };
  const done = await scheduledRun(db);
  assert.equal(done.state, "done", done.error ?? "");
  assert.equal(strict, false, "tar may report a file that changed while it was read");
  assert.deepEqual(staged.map((body) => JSON.parse(body) as unknown), [{ database: "changed during capture" }]);
  assert.ok(done.steps.some((entry) => /changes accepted/.test(entry.text)));
  assert.deepEqual([...docker.running], [composeName]);
});

test("a scheduled backup in stop mode stops the project for the copy and starts it again", async () => {
  const { db, id, composeName } = await runningProject("Ledger");
  saveProjectBackupSettings(db, id, { copyMode: "stop" });
  let stopped = 0;
  const stop = docker.stopContainers.bind(docker);
  docker.stopContainers = async (ids) => { stopped += 1; return stop(ids); };
  docker.stagedTreeDigest = async () => assert.fail("A stopped project is copied directly");
  const done = await scheduledRun(db);
  assert.equal(done.state, "done", done.error ?? "");
  assert.equal(stopped, 1);
  assert.ok(done.steps.some((entry) => /stopped while it is copied/.test(entry.text)));
  assert.deepEqual([...docker.running], [composeName]);
  assert.equal(getInstance(id)?.paused, false);
});

test("a scheduled backup in dump mode runs the dump in the service first and keeps it with the project's data", async () => {
  const { db, id, composeName } = await runningProject("Orders");
  saveProjectBackupSettings(db, id, { copyMode: "dump", dumpService: "db", dumpCommand: "pg_dump app" });
  const calls: string[][] = [];
  let order = "";
  docker.dumpToFile = async (project, service, command, file) => {
    calls.push([project, service, command]);
    order += "dump,";
    fs.writeFileSync(file, "dump bytes");
    return { size: 10 };
  };
  const exportTar = docker.exportTar.bind(docker);
  docker.exportTar = async (...args) => { order += "copy,"; return exportTar(...args); };
  docker.stagedTreeDigest = async (_target, file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  docker.stopContainers = async () => assert.fail("Dump mode keeps the project running");
  const done = await scheduledRun(db);
  assert.equal(done.state, "done", done.error ?? "");
  assert.deepEqual(calls, [[composeName, "db", "pg_dump app"]]);
  assert.equal(order, "dump,copy,");
  const dump = path.join(managedVolumesRoot(currentVolumeRoots(), id).container, DUMP_DIRECTORY, "db.dump");
  assert.equal(fs.readFileSync(dump, "utf8"), "dump bytes");
  assert.equal(fs.existsSync(`${dump}.partial`), false);
});

test("a failed dump skips that project in a scheduled backup and leaves no partial dump", async () => {
  const { db, id, composeName } = await runningProject("Billing");
  saveProjectBackupSettings(db, id, { copyMode: "dump", dumpService: "db", dumpCommand: "pg_dump app" });
  docker.dumpToFile = async (_project, _service, _command, file) => {
    fs.writeFileSync(file, "half a dump");
    throw new Error("pg_dump: connection refused");
  };
  const done = await scheduledRun(db);
  assert.equal(done.state, "done", done.error ?? "");
  assert.match(done.warning ?? "", /Billing \(The dump command for Billing \(service db\) failed: pg_dump: connection refused\)/);
  assert.ok(done.steps.some((entry) => /^Skipped Billing:/.test(entry.text)));
  const dir = path.join(managedVolumesRoot(currentVolumeRoots(), id).container, DUMP_DIRECTORY);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.deepEqual([...docker.running], [composeName]);
});

test("a scheduled full backup keeps every other project when one of them cannot be copied", async () => {
  const broken = await runningProject("Broken");
  const healthy = await runningProject("Healthy");
  saveProjectBackupSettings(broken.db, broken.id, { copyMode: "dump", dumpService: "db", dumpCommand: "pg_dump app" });
  saveProjectBackupSettings(healthy.db, healthy.id, { copyMode: "live" });
  docker.dumpToFile = async () => { throw new Error("pg_dump: connection refused"); };
  docker.stagedTreeDigest = async (_target, file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const job = await startFullBackup(PASS, healthy.db, { id: crypto.randomUUID(), windowEndsAt: null });
  const done = await until(() => { const v = getFullBackup(job.id, healthy.db); return v?.state !== "running" ? v : null; }, "the scheduled backup");
  await stopFullBackups();
  assert.equal(done.state, "done", done.error ?? "");
  assert.match(done.warning ?? "", /^1 project was not backed up: Broken/);
  assert.ok(done.steps.some((entry) => /1 skipped/.test(entry.text)));
  const file = scheduledBackupFile("full", job.id);
  await receiveUpload(fs.createReadStream(file), fs.statSync(file).size);
  const preview = await inspectFull(PASS, healthy.db);
  assert.deepEqual(preview.projects.map((project) => project.name), ["Healthy"]);
  assert.deepEqual([...docker.running].sort(), [broken.composeName, healthy.composeName].sort());
});

test("a manual full backup keeps every other project when one of them cannot be copied, and resumes it", async () => {
  const broken = await runningProject("Manual");
  const healthy = await runningProject("Kept");
  const exportTar = docker.exportTar.bind(docker);
  docker.exportTar = async (source, ...rest) => {
    if (source.kind === "bind" && path.basename(source.hostPath) === String(broken.id)) throw new Error("the disk is full");
    return exportTar(source, ...rest);
  };
  const job = await startFullBackup(PASS, broken.db);
  const done = await until(() => { const v = getFullBackup(job.id, broken.db); return v?.state !== "running" ? v : null; }, "the manual backup");
  assert.equal(done.state, "done", done.error ?? "");
  assert.match(done.warning ?? "", /^1 project was not backed up: Manual \(the disk is full\)/);
  assert.deepEqual([...docker.running].sort(), [broken.composeName, healthy.composeName].sort());
  assert.deepEqual([...docker.paused], [], "nothing is left paused");
  const file = fullBackupFile(job.id, broken.db);
  assert.ok(file);
  await receiveUpload(fs.createReadStream(file.path), file.size);
  assert.deepEqual((await inspectFull(PASS, broken.db)).projects.map((project) => project.name), ["Kept"]);
});

test("a manual full backup copies a running project from a snapshot: paused only for the last copy, never stopped", async () => {
  const { db, id, bind, composeName } = await runningProject("Live site");
  docker.stopContainers = async () => assert.fail("A snapshot never stops the project");
  docker.stagedTreeDigest = async () => assert.fail("A snapshot is digested by the engine");
  const exportTar = docker.exportTar.bind(docker);
  docker.exportTar = async (...args) => {
    assert.deepEqual([...docker.paused], [composeName], "the last copy happens while the project is paused");
    assert.equal(actionRegistry.tryStart(projectRepoKey(id), "deploy", { projectId: id }, async () => ({ ok: true })), null, "nothing deploys it meanwhile");
    const recorded = JSON.parse(String(db.prepare("SELECT quiesced_json FROM full_backups WHERE state = 'running'").pluck().get())) as Record<string, { frozenIds?: string[] }>;
    assert.deepEqual(recorded[String(id)]?.frozenIds, [composeName], "the paused containers are recorded before they are paused");
    return exportTar(...args);
  };
  const job = await startFullBackup(PASS, db);
  const done = await until(() => { const v = getFullBackup(job.id, db); return v?.state !== "running" ? v : null; }, "the manual backup");
  assert.equal(done.state, "done", done.error ?? "");
  assert.deepEqual(docker.pauses, [`pause ${composeName}`, `resume ${composeName}`]);
  assert.deepEqual([...docker.running], [composeName]);
  assert.equal(getInstance(id)?.paused, false);
  assert.ok(done.steps.some((entry) => /Live site \(snapshot; it keeps running\)/.test(entry.text)));
  assert.ok(done.steps.some((entry) => /Live site was paused for \d+\.\d s/.test(entry.text)));
  assert.equal(String(db.prepare("SELECT quiesced_json FROM full_backups WHERE id = ?").pluck().get(job.id)), "{}");

  // The snapshot verifies on restore like a stopped copy, and the project is started again rather than held for review.
  const file = fullBackupFile(job.id, db);
  assert.ok(file);
  await receiveUpload(fs.createReadStream(file.path), file.size);
  const preview = await inspectFull(PASS, db);
  assert.deepEqual(preview.projects.map((project) => [project.name, project.wasRunning]), [["Live site", true]]);
  assert.equal(preview.findings.some((finding) => /storage review/.test(finding.message)), false);
  assert.deepEqual(docker.volumes.get(bind), { database: "before" });
});

test("a snapshot resumes a project it paused when the copy fails, and after a restart", async () => {
  const { db, id, composeName } = await runningProject("Paused once");
  const other = await runningProject("Already paused");
  docker.paused.add(other.composeName);
  docker.exportTar = async () => { throw new Error("the disk is full"); };
  const job = await startFullBackup(PASS, db);
  const done = await until(() => { const v = getFullBackup(job.id, db); return v?.state !== "running" ? v : null; }, "the manual backup");
  assert.equal(done.state, "done", done.error ?? "");
  assert.match(done.warning ?? "", /Paused once \(the disk is full\)/);
  assert.deepEqual([...docker.paused], [other.composeName], "a container paused before the backup stays paused, and only that one");
  assert.deepEqual(docker.pauses, [`pause ${composeName}`, `resume ${composeName}`]);

  // A restart while a snapshot had the project paused: the record says what to resume.
  docker.paused.add(composeName);
  db.prepare("INSERT INTO full_backups (id, state, quiesced_json, created_at, updated_at) VALUES ('22222222-2222-2222-2222-222222222222', 'running', ?, ?, ?)")
    .run(JSON.stringify({ [String(id)]: { wasRunning: true, paused: false, containerIds: [composeName], frozenIds: [composeName] } }), new Date().toISOString(), new Date().toISOString());
  await reconcileFullBackups(db);
  assert.deepEqual([...docker.paused], [other.composeName]);
  assert.ok(docker.running.has(composeName));
  assert.equal(getFullBackup("22222222-2222-2222-2222-222222222222", db)?.state, "failed");
});

test("a project's own backup archives only that project, goes offsite under its own key, and restores as a new project", async () => {
  const orders = await runningProject("Orders");
  const other = await runningProject("Other");
  const { db } = orders;
  saveProjectBackupSettings(db, orders.id, { copyMode: "dump", dumpService: "db", dumpCommand: "pg_dump app" });
  saveBackupSettings(db, { passphrase: PASS, b2: { region: "us-west-004", bucket: "fixture-bucket", prefix: "backup", keyId: "test-id", applicationKey: "test-key" } }, Date.now());
  const dumps: string[] = [];
  docker.dumpToFile = async (project, _service, _command, file) => { dumps.push(project); fs.writeFileSync(file, "dump bytes"); return { size: 10 }; };
  const copied: string[] = [];
  const exportTar = docker.exportTar.bind(docker);
  docker.exportTar = async (source, ...rest) => { copied.push(source.kind === "bind" ? source.hostPath : source.name); return exportTar(source, ...rest); };
  docker.stagedTreeDigest = async (_target, file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  docker.stopContainers = async () => assert.fail("Dump mode keeps the project running");

  const run = queueProjectBackupNow(db, orders.id, Date.now());
  assert.throws(() => queueProjectBackupNow(db, other.id, Date.now()), /Another project backup/);
  const uploads: { key: string; size: number }[] = [];
  const worker = new ScheduledBackupWorker(async (_settings, archive) => { uploads.push({ key: archive.key, size: archive.size }); });
  try {
    worker.start();
    await until(() => {
      worker.wake();
      const state = projectBackupRun(db, run.id);
      assert.notEqual(state?.archive_state, "failed", state?.archive_error ?? undefined);
      return state?.upload_state === "done" || null;
    }, "the project's backup and upload");
  } finally { await worker.stop(); }
  assert.deepEqual(dumps, [orders.composeName]);
  assert.equal(copied.length, 1, "only the chosen project is copied");
  assert.equal(path.basename(copied[0]), String(orders.id));
  assert.equal(uploads.length, 1);
  assert.match(uploads[0].key, new RegExp(`^backup/[0-9a-f-]{36}/projects/${orders.id}/stackport-project-${orders.id}-${run.id}\\.spbackup$`));
  assert.equal(isProjectBackupKey("backup", uploads[0].key), true);
  assert.equal(isProjectBackupKey("backup", uploads[0].key.replace(`/projects/${orders.id}/`, `/projects/${other.id}/`)), false);
  const local = projectDownload(db, run.id);
  assert.ok(local);
  assert.equal(local.size, uploads[0].size);
  assert.equal(Number(db.prepare("SELECT COUNT(*) FROM full_backups WHERE scheduled = 1").pluck().get()), 0, "the project run's working record is removed once it is published");

  assert.throws(() => startProjectRestore(db, run.id, "orders", "admin"), /already exists/);
  startProjectRestore(db, run.id, "Orders copy", "admin");
  await projectRestoresIdle();
  const restored = projectBackupRun(db, run.id);
  assert.equal(restored?.restore_state, "done", restored?.restore_error ?? "");
  assert.ok(restored?.restored_project_id);
  const copy = getInstance(restored.restored_project_id);
  assert.equal(copy?.name, "Orders copy");
  const roots = currentVolumeRoots();
  assert.deepEqual(docker.volumes.get(`bind:${managedVolumesRoot(roots, restored.restored_project_id).host}`), { database: "before" });
  assert.deepEqual([...docker.running].sort(), [orders.composeName, other.composeName].sort());
});

test("cancelling a full backup stops its subprocess, clears staging, and permits retries", async () => {
  const { getDatabase } = await import("../src/config/database");
  const db = getDatabase();
  const started = await startFullBackup(PASS, db);
  assert.match(String(db.prepare("SELECT file FROM full_backups WHERE id = ?").pluck().get(started.id)), new RegExp(`${started.id}\\.spbackup$`));
  assert.equal(started.file, null);
  assert.equal(cancelFullBackup(started.id), true);
  await stopFullBackups();
  assert.equal(getFullBackup(started.id, db)?.state, "failed");
  assert.equal(fullBackupFile(started.id, db), null);
  assert.equal(fs.existsSync(path.join(backupsDir(), `.full-${started.id}`)), false);
  const retry = await startFullBackup(PASS, db);
  const completed = await until(() => {
    const progress = getFullBackup(retry.id, db);
    return progress?.state !== "running" ? progress : null;
  }, "the retry");
  assert.equal(completed.state, "done", completed.error ?? "");
  await stopFullBackups();
});

test("cancelling during volume discovery leaves the running project alone", async () => {
  const { getDatabase } = await import("../src/config/database");
  const db = getDatabase();
  const id = Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type) VALUES ('Discovery', 'github')").run().lastInsertRowid);
  const composeName = expectedComposeProjectName({ composeName: `${id}-${slugify("Discovery")}` });
  docker.running.add(composeName);
  let finishDiscovery!: (mounts: MountedVolume[]) => void;
  const discovery = new Promise<MountedVolume[]>((resolve) => { finishDiscovery = resolve; });
  let discovering = false;
  let stopped = false;
  docker.mountedVolumes = () => { discovering = true; return discovery; };
  docker.stopContainers = async () => { stopped = true; };
  const job = await startFullBackup(PASS, db);
  try {
    await until(() => discovering || null, "volume discovery");
    assert.equal(cancelFullBackup(job.id), true);
  } finally {
    finishDiscovery([]);
    await stopFullBackups();
  }
  assert.equal(stopped, false);
  assert.equal(getInstance(id)?.paused, false);
  assert.equal(getFullBackup(job.id, db)?.state, "failed");
});

test("scheduled full backup cleanup is retried after an online job fails", async (t) => {
  const { getDatabase } = await import("../src/config/database");
  const db = getDatabase();
  const id = crypto.randomUUID();
  const staging = path.join(backupsDir(), `.full-${id}`);
  const scratch = path.join(staging, ".project-export-fixture", "verify-fixture");
  const rm = fs.promises.rm;
  let privilegedCleanup = false;
  const removal = t.mock.method(fs.promises, "rm", async (target: fs.PathLike, options?: fs.RmOptions) => {
    if (target === staging && !privilegedCleanup) throw Object.assign(new Error("Fixture directory requires Docker"), { code: "EACCES" });
    return rm(target, options);
  });
  fullDeps.engine = async () => null;
  const job = await startFullBackup(PASS, db, { id, windowEndsAt: null });
  fs.mkdirSync(scratch, { recursive: true });
  fs.writeFileSync(path.join(scratch, "data"), "temporary database fixture");
  assert.equal(cancelFullBackup(job.id), true);
  await stopFullBackups();
  const failed = getFullBackup(id, db);
  assert.equal(failed?.state, "failed");
  await reconcileFullBackups(db);
  assert.equal(fs.existsSync(scratch), true);
  assert.equal(db.prepare("SELECT cleanup_pending FROM full_backups WHERE id = ?").pluck().get(id), 1);

  docker.remove = async (source) => {
    assert.equal(source.kind, "bind");
    assert.equal(path.basename(source.hostPath), "verify-fixture");
    privilegedCleanup = true;
  };
  fullDeps.engine = async () => docker;
  await reconcileFullBackups(db);
  removal.mock.restore();
  assert.equal(privilegedCleanup, true);
  assert.equal(fs.existsSync(staging), false);
  assert.equal(db.prepare("SELECT cleanup_pending FROM full_backups WHERE id = ?").pluck().get(id), 0);
  assert.deepEqual(getFullBackup(id, db), failed);
});

test("recovery removes unpublished final archives and preserves completed downloads", async () => {
  const { getDatabase } = await import("../src/config/database");
  const db = getDatabase();
  const stamp = new Date().toISOString();
  const namePrefix = `stackport-full-${stamp.slice(0, 19).replace(/:/g, "-")}`;
  const insert = db.prepare("INSERT INTO full_backups (id, state, file, created_at, updated_at, cleanup_pending) VALUES (?, ?, ?, ?, ?, 1)");
  const interrupted = crypto.randomUUID();
  const legacy = crypto.randomUUID();
  const completed = `${legacy.slice(0, 8)}-71eb-4f22-819b-9e1de74de235`;
  const interruptedName = `${namePrefix}-${interrupted}.spbackup`;
  const legacyName = `${namePrefix}-${legacy.slice(0, 8)}.spbackup`;
  const publishedName = `stackport-full-2000-01-01T00-00-00-${legacy.slice(0, 8)}.spbackup`;
  insert.run(interrupted, "running", interruptedName, stamp, stamp);
  insert.run(legacy, "running", null, stamp, stamp);
  insert.run(completed, "done", publishedName, stamp, stamp);
  fs.mkdirSync(backupsDir(), { recursive: true });
  for (const name of [interruptedName, legacyName, `${legacyName}.partial`, publishedName]) {
    fs.writeFileSync(path.join(backupsDir(), name), "sealed archive fixture");
  }

  await reconcileFullBackups(db);
  assert.equal(getFullBackup(interrupted, db)?.state, "failed");
  assert.equal(getFullBackup(legacy, db)?.state, "failed");
  assert.equal(fullBackupFile(interrupted, db), null);
  assert.equal(fullBackupFile(completed, db)?.name, publishedName);
  assert.deepEqual(fs.readdirSync(backupsDir()), [publishedName]);
});

test("a full backup in stop mode stops each project only while it is copied, and restores on another instance with its data, route, branch and commit", async () => {
  const { getDatabase } = await import("../src/config/database");
  const db = getDatabase();
  const id = Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type, internal_port, paused, desired_branch, github_repo) VALUES ('Shop','github', 3000, 0, 'main', 'owner/shop')").run().lastInsertRowid);
  saveProjectBackupSettings(db, id, { copyMode: "stop" });
  const sealed = sealEnvVariables([{ key: "DB_PASSWORD", value: "s3cret-value" }]);
  db.prepare("INSERT INTO project_env_files (instance_id, relative_path, variables_json, variables_enc) VALUES (?, '.env', ?, ?)").run(id, sealed.json, sealed.enc);
  db.prepare("INSERT INTO project_domains (instance_id, domain, use_ssl, service, container_port) VALUES (?, 'shop.example.com', 1, 'web', 3000)").run(id);
  db.prepare("INSERT INTO instance_deployments (instance_id, commit_sha, branch, status) VALUES (?, 'abc1234def', 'v2', 'active')").run(id);
  addManagedDomain("example.com");
  const previewBranch = createInstance(requireInstance(id).projectId, { branch: "feature/preview", envMode: "shared_primary", generateHostname: true });
  const organization = { purpose: "Client", environment: "production", tags: ["ops"] };
  updateProject(id, { groupName: "Customer", classification: organization });
  const roots = currentVolumeRoots();
  fs.mkdirSync(`${roots.containerDataRoot}/volumes/${id}`, { recursive: true });
  docker.volumes.set(`bind:${managedVolumesRoot(roots, id).host}`, { "db/PG_VERSION": "16", "uploads/a.png": "A" });
  const composeName = expectedComposeProjectName({ composeName: `${id}-${slugify("Shop")}` });
  docker.running.add(composeName);
  let stops = 0;
  docker.stopContainers = async (ids) => {
    stops += 1;
    assert.deepEqual(ids, [composeName]);
    docker.running.delete(composeName);
    emitProjectDeploy({ projectId: id, action: "stop", stream: "status", message: "Stop completed", done: true, ok: true });
    assert.equal(actionRegistry.tryStart(projectRepoKey(id), "deploy", { projectId: id }, async () => ({ ok: true })), null);
  };

  await assert.rejects(() => startFullBackup("short", db), /at least 12/);
  const started = await startFullBackup(PASS, db);
  const done = await until(() => { const v = getFullBackup(started.id, db); return v && v.state !== "running" ? v : null; }, "the backup");
  assert.equal(done.state, "done", done.error ?? "");
  assert.equal(stops, 1, "the running project was stopped once, for its own copy");
  assert.deepEqual([...docker.running], [composeName], "and it runs again");
  assert.equal((db.prepare("SELECT paused FROM project_instances WHERE id = ?").get(id) as { paused: number }).paused, 0, "automation is back");
  assert.equal((db.prepare("SELECT quiesced_json FROM full_backups WHERE id = ?").get(started.id) as { quiesced_json: string }).quiesced_json, "{}");
  const file = fullBackupFile(started.id, db);
  assert.ok(file && file.size > 0);

  // A separate destination database and filesystem: upload, inspect, and run the
  // real offline instance restore before importing the project's archive.
  const destination = path.join(roots.containerDataRoot, "destination");
  closeDatabase();
  Object.assign(config, {
    sqlitePath: path.join(destination, "stackport.sqlite"),
    deployRoot: path.join(destination, "repos"),
    scriptsDir: path.join(destination, "scripts"),
  });
  const { initializeDatabase } = await import("../src/config/database");
  const target = initializeDatabase();
  legacyProjectInsert(target, "INSERT INTO projects (name, source_type) VALUES ('Old target project', 'upload')").run();
  const uploaded = await receiveUpload(fs.createReadStream(file.path), file.size);
  assert.equal(uploaded.size, file.size);
  await assert.rejects(() => inspectFull("not the passphrase"), /./);
  const initialPreview = await inspectFull(PASS, target);
  const preview = await inspectFull(PASS, target);
  assert.deepEqual(preview.projects, initialPreview.projects, "a reloaded preview can recheck the uploaded archive");
  assert.deepEqual(preview.projects.map((p) => [p.name, p.hostnames, p.wasRunning]), [["Shop", ["shop.example.com"], true], [previewBranch.name, ["shop-feature-preview.example.com"], false]]);
  assert.equal(preview.current.projects, 1);

  await assert.rejects(() => confirmFull({ previewId: preview.previewId, passphrase: PASS, mode: "recover", confirm: "wrong name" }, target), /Type the name/);
  const launched: { file: string; mode: string }[] = [];
  restoreDeps.launchHostRestore = async (hostFile, mode, hostPassphrase) => {
    launched.push({ file: hostFile, mode });
    assert.ok(hostPassphrase.endsWith("/.passphrase"));
    assert.equal(fs.readFileSync(hostPassphrase, "utf8"), PASS);
    closeDatabase();
    restoreBackup({ archivePath: hostFile, passphrase: PASS, mode: "recover", sqlitePath: config.sqlitePath, deployRoot: config.deployRoot, scriptsDir: config.scriptsDir });
    initializeDatabase();
  };
  await confirmFull({ previewId: preview.previewId, passphrase: PASS, mode: "recover", confirm: preview.confirmName }, target);
  assert.equal(launched.length, 1);
  assert.match(launched[0].file, /restore\/parts\/parts\/instance\.spbackup$/);
  assert.equal(readPlan()?.projects.length, 2);

  const restoredDb = getDatabase();
  assert.equal((restoredDb.prepare("SELECT COUNT(*) AS n FROM projects").get() as { n: number }).n, 0, "the level-1 restore replaced B's old project records");
  docker.volumes.clear();
  docker.running.clear();
  const deploys: { branch: string | null; commit: string | null }[] = [];
  restoreDeps.deploy = async (_id, branch, commit) => { deploys.push({ branch, commit }); docker.running.add("restored"); return { ok: true, output: "" }; };
  const issued: string[] = [];
  restoreDeps.issueSsl = async (_id, domain) => { issued.push(domain); return { ok: true, output: "" }; };

  await assert.rejects(() => finishProjects("", restoredDb), /passphrase/);
  await finishProjects(PASS, restoredDb);
  await until(() => (readPlan() === null ? true : null), "the restore to finish");
  const copy = legacyRow<{ id: number; name: string; paused: number }>(restoredDb, ["id", "name", "paused"], "i.id = (SELECT primary_instance_id FROM projects ORDER BY id LIMIT 1)")!;
  assert.equal(copy.name, "Shop");
  assert.equal(copy.paused, 0, "it was running, so it runs");
  assert.deepEqual(deploys, [{ branch: "v2", commit: "abc1234def" }], "the branch and commit that ran");
  const domain = restoredDb.prepare("SELECT domain, service, container_port, use_ssl FROM project_domains WHERE instance_id = ?").get(copy.id) as { domain: string; service: string; container_port: number; use_ssl: number };
  assert.deepEqual({ ...domain }, { domain: "shop.example.com", service: "web", container_port: 3000, use_ssl: 0 });
  assert.ok(issued.includes("shop.example.com"), "the certificate is asked for the hostname that served TLS");
  assert.deepEqual(docker.volumes.get(`bind:${managedVolumesRoot(currentVolumeRoots(), copy.id).host}`), { "db/PG_VERSION": "16", "uploads/a.png": "A" }, "the data is back on B, verified");
  const { tryReadEnvVariables } = await import("../src/modules/projects/envFiles");
  const env = restoredDb.prepare("SELECT * FROM project_env_files WHERE instance_id = ?").get(copy.id) as Parameters<typeof tryReadEnvVariables>[0];
  assert.equal(tryReadEnvVariables(env)?.[0]?.value, "s3cret-value", "the restored environment secret decrypts");
  const [restoredBranch] = listInstanceViews(requireInstance(copy.id).projectId).filter((item) => !item.isPrimary);
  assert.equal(getInstance(copy.id)?.groupName, "Customer");
  assert.deepEqual(getInstance(copy.id)?.classification, organization);
  assert.equal(restoredBranch.groupName, "Customer");
  assert.deepEqual(restoredBranch.classification, { ...organization, environment: null });
  assert.equal(restoredBranch.desiredBranch, "feature/preview");
  assert.equal(restoredBranch.envMode, "shared_primary");
  assert.equal(listProjectEnvFiles(restoredBranch.id)[0].projectId, copy.id);
});

test("a file that is not a full backup is refused, and so is an empty or oversized upload", async () => {
  await assert.rejects(() => receiveUpload(Readable.from([Buffer.from("x")]), 0), /size/);
  await receiveUpload(Readable.from([Buffer.from("not an archive at all")]), 21);
  await assert.rejects(() => inspectFull(PASS), /./);
});

test("the dashboard previews and launches a configuration-only archive through the host restore", async () => {
  const { getDatabase } = await import("../src/config/database");
  const db = getDatabase();
  legacyProjectInsert(db, "INSERT INTO projects (name, source_type) VALUES ('Configuration fixture', 'github')").run();
  const file = path.join(path.dirname(config.sqlitePath), "configuration-fixture.spbackup");
  createBackup({ level: 2, outPath: file, passphrase: PASS, db });
  await receiveUpload(fs.createReadStream(file), fs.statSync(file).size);
  await assert.rejects(() => inspectFull("incorrect passphrase", db));
  const preview = await inspectFull(PASS, db);
  assert.equal(preview.configurationOnly, true);
  assert.deepEqual(preview.projects, []);
  const replacement = path.join(path.dirname(config.sqlitePath), "replacement-fixture.spbackup");
  setInstanceName("Replacement fixture", db);
  createBackup({ level: 2, outPath: replacement, passphrase: PASS, db });
  setInstanceName(preview.confirmName, db);
  await receiveUpload(fs.createReadStream(replacement), fs.statSync(replacement).size);
  let launched = false;
  restoreDeps.launchHostRestore = async (hostFile) => {
    assert.match(hostFile, /\/restore\/upload\.spbackup$/);
    const destination = path.join(path.dirname(config.sqlitePath), "configuration-destination", "stackport.sqlite");
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const result = restoreBackup({ archivePath: hostFile, passphrase: PASS, mode: "recover", sqlitePath: destination,
      scriptsDir: path.join(path.dirname(destination), "scripts"), deployRoot: path.join(path.dirname(destination), "repos") });
    assert.equal(result.manifest.tables.projects, 1);
    launched = true;
  };
  const rechecked = await inspectFull(PASS, db);
  assert.equal(rechecked.source.instance.name, "Replacement fixture");
  assert.notEqual(rechecked.previewId, preview.previewId);
  await assert.rejects(() => confirmFull({ previewId: preview.previewId, passphrase: PASS, mode: "recover", confirm: preview.confirmName }, db), /preview has changed/);
  await assert.rejects(() => confirmFull({ previewId: rechecked.previewId, passphrase: "incorrect passphrase", mode: "recover", confirm: preview.confirmName }, db));
  assert.equal(launched, false);
  await confirmFull({ previewId: rechecked.previewId, passphrase: PASS, mode: "recover", confirm: preview.confirmName }, db);
  assert.equal(launched, true);
  assert.equal((await restoreStatus()).finish?.finished, true);
  assert.equal(readPlan(), null);
});

test("a copy that fails gives every project back, and a restart in the middle does too", async () => {
  const { getDatabase } = await import("../src/config/database");
  const db = getDatabase();
  const id = Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type, paused) VALUES ('Shop','github', 0)").run().lastInsertRowid);
  saveProjectBackupSettings(db, id, { copyMode: "stop" });
  fs.mkdirSync(`${currentVolumeRoots().containerDataRoot}/volumes/${id}`, { recursive: true });
  const composeName = expectedComposeProjectName({ composeName: `${id}-${slugify("Shop")}` });
  docker.running.add(composeName);
  docker.exportTar = async () => { throw new Error("the disk is full"); };

  const started = await startFullBackup(PASS, db);
  const failed = await until(() => { const v = getFullBackup(started.id, db); return v && v.state !== "running" ? v : null; }, "the failure");
  assert.equal(failed.state, "done", "the project is skipped, and the instance is still backed up");
  assert.match(failed.warning ?? "", /disk is full/);
  assert.deepEqual([...docker.running], [composeName], "the project is running again");
  assert.equal((db.prepare("SELECT paused FROM project_instances WHERE id = ?").get(id) as { paused: number }).paused, 0);

  // A restart while a project was stopped: the record says what to give back.
  docker.running.clear();
  db.prepare("UPDATE project_instances SET paused = 1 WHERE id = ?").run(id);
  db.prepare("INSERT INTO full_backups (id, state, quiesced_json, created_at, updated_at) VALUES ('11111111-1111-1111-1111-111111111111', 'running', ?, ?, ?)").run(JSON.stringify({ [String(id)]: { wasRunning: true, paused: false } }), new Date().toISOString(), new Date().toISOString());
  await reconcileFullBackups(db);
  assert.deepEqual([...docker.running], [composeName], "started again after the restart");
  assert.equal((db.prepare("SELECT paused FROM project_instances WHERE id = ?").get(id) as { paused: number }).paused, 0);
  assert.equal(getFullBackup("11111111-1111-1111-1111-111111111111", db)?.state, "failed");
});

test("a running project originally paused regains its pause, and a stopped project is not started", async () => {
  const { getDatabase } = await import("../src/config/database");
  const db = getDatabase();
  const runningId = Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type, paused) VALUES ('Paused running','github', 1)").run().lastInsertRowid);
  const stoppedId = Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type, paused) VALUES ('Stopped','github', 0)").run().lastInsertRowid);
  saveProjectBackupSettings(db, runningId, { copyMode: "stop" });
  const runningName = expectedComposeProjectName({ composeName: `${runningId}-${slugify("Paused running")}` });
  docker.running.add(runningName);
  const start = docker.startContainers.bind(docker);
  const starts: string[] = [];
  docker.startContainers = async (ids) => { starts.push(...ids); await start(ids); };

  const job = await startFullBackup(PASS, db);
  const done = await until(() => { const v = getFullBackup(job.id, db); return v && v.state !== "running" ? v : null; }, "the backup");
  assert.equal(done.state, "done", done.error ?? "");
  assert.deepEqual(starts, [runningName]);
  assert.ok(docker.running.has(runningName));
  assert.equal(getInstance(runningId)?.paused, true);
  assert.equal(getInstance(stoppedId)?.paused, false);
});

test("a backup remains running until the last project's recovery finishes", async () => {
  const { getDatabase } = await import("../src/config/database");
  const db = getDatabase();
  const id = Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type) VALUES ('Shop','github')").run().lastInsertRowid);
  saveProjectBackupSettings(db, id, { copyMode: "stop" });
  docker.running.add(expectedComposeProjectName({ composeName: `${id}-${slugify("Shop")}` }));
  const start = docker.startContainers.bind(docker);
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  let recovering = false;
  docker.startContainers = async (ids) => { recovering = true; await blocked; await start(ids); };

  const job = await startFullBackup(PASS, db);
  try {
    await until(() => recovering || null, "recovery to start");
    assert.equal(getFullBackup(job.id, db)?.state, "running");
    assert.equal(fullBackupFile(job.id, db), null);
    assert.equal(actionRegistry.get(projectRepoKey(id))?.status, "running");
  } finally { release(); }
  const done = await until(() => { const v = getFullBackup(job.id, db); return v && v.state !== "running" ? v : null; }, "recovery to finish");
  assert.equal(done.state, "done", done.error ?? "");
});

test("anonymous and custom-named volumes a project mounts are backed up and restored under readable names", async () => {
  const { getDatabase } = await import("../src/config/database");
  const db = getDatabase();
  const id = Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type) VALUES ('Broker','github')").run().lastInsertRowid);
  const name = expectedComposeProjectName({ composeName: `${id}-${slugify("Broker")}` });
  docker.running.add(name);
  const data = "a".repeat(64);
  const log = "b".repeat(64);
  docker.volumes.set(`named:${data}`, { "mosquitto.db": "retained messages" });
  docker.volumes.set(`named:${log}`, { "mosquitto.log": "started" });
  docker.volumes.set("named:shared-certs", { "ca.pem": "certificate" });
  docker.mountedVolumes = async () => [
    { name: data, service: "mosquitto", destination: "/mosquitto/data" },
    { name: log, service: "mosquitto", destination: "/mosquitto/log" },
    { name: "shared-certs", service: "mosquitto", destination: "/certs" },
  ];

  const job = await startFullBackup(PASS, db);
  const done = await until(() => { const v = getFullBackup(job.id, db); return v?.state !== "running" ? v : null; }, "the backup");
  assert.equal(done.state, "done", done.error ?? "");
  assert.equal(done.warning, null);
  assert.deepEqual([...docker.running], [name]);
  const file = fullBackupFile(job.id, db);
  assert.ok(file);
  await receiveUpload(fs.createReadStream(file.path), file.size);
  const preview = await inspectFull(PASS, db);
  const notes = preview.findings.map((finding) => finding.message).filter((message) => message.startsWith("Broker:"));
  assert.equal(notes.length, 3);
  assert.ok(notes.some((note) => note.includes("mounted at /mosquitto/data in service mosquitto") && note.includes("\"anon-mosquitto-data\"")));
  assert.ok(notes.some((note) => note.includes("\"anon-mosquitto-log\"")));
  assert.ok(notes.some((note) => note.includes("\"vol-shared-certs\"")));

  // Restored as a new project from the project's own archive: each volume becomes a Compose volume of the new project.
  const { importProject } = await import("../src/modules/backup/projectArchive");
  const part = path.join(currentVolumeRoots().containerDataRoot, "restore", "parts", "parts", `project-${id}.spbackup`);
  assert.ok(fs.existsSync(part));
  const restored = await importProject({ archivePath: part, passphrase: PASS, db, engine: docker, name: "Broker copy" });
  const copyName = expectedComposeProjectName({ composeName: `${restored.instanceId}-broker-copy` });
  assert.deepEqual(docker.volumes.get(`named:${copyName}_anon-mosquitto-data`), { "mosquitto.db": "retained messages" });
  assert.deepEqual(docker.volumes.get(`named:${copyName}_anon-mosquitto-log`), { "mosquitto.log": "started" });
  assert.deepEqual(docker.volumes.get(`named:${copyName}_vol-shared-certs`), { "ca.pem": "certificate" });
  assert.ok(restored.warnings.some((warning) => /mounted at \/mosquitto\/data in service mosquitto \(anonymous on the source\) was restored as/.test(warning)));
  assert.ok(restored.warnings.some((warning) => /named "shared-certs" on the source/.test(warning)));
});

test("failed recovery stops the backup, survives cleanup, and is retried without losing the original state", async () => {
  const { getDatabase } = await import("../src/config/database");
  const db = getDatabase();
  const id = Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type) VALUES ('Shop','github')").run().lastInsertRowid);
  const next = Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type) VALUES ('Next','github')").run().lastInsertRowid);
  saveProjectBackupSettings(db, id, { copyMode: "stop" });
  saveProjectBackupSettings(db, next, { copyMode: "stop" });
  const name = expectedComposeProjectName({ composeName: `${id}-${slugify("Shop")}` });
  const nextName = expectedComposeProjectName({ composeName: `${next}-${slugify("Next")}` });
  docker.running.add(name);
  docker.running.add(nextName);
  const stopped: string[] = [];
  const stop = docker.stopContainers.bind(docker);
  docker.stopContainers = async (ids) => { stopped.push(...ids); await stop(ids); };
  const start = docker.startContainers.bind(docker);
  docker.startContainers = async () => { throw new Error("Docker could not start the container"); };

  const job = await startFullBackup(PASS, db);
  const failed = await until(() => { const v = getFullBackup(job.id, db); return v && v.state === "failed" ? v : null; }, "the recovery failure");
  assert.match(failed.error ?? "", /Docker could not start/);
  assert.deepEqual(stopped, [name], "do not stop more projects after recovery fails");
  assert.ok(docker.running.has(nextName));
  const pending = (): Record<string, unknown> => JSON.parse((db.prepare("SELECT quiesced_json FROM full_backups WHERE id = ?").get(job.id) as { quiesced_json: string }).quiesced_json) as Record<string, unknown>;
  assert.deepEqual(pending(), { [String(id)]: { wasRunning: true, paused: false, containerIds: [name] } });
  assert.equal(getInstance(id)?.paused, false, "the temporary pause is cleared even after a failed start");
  assert.equal(deleteFullBackup(job.id, db), false);
  await assert.rejects(() => startFullBackup(PASS, db), /awaiting recovery/);
  db.prepare("UPDATE full_backups SET updated_at = '2000-01-01T00:00:00Z' WHERE id = ?").run(job.id);
  await reconcileFullBackups(db);
  assert.deepEqual(pending(), { [String(id)]: { wasRunning: true, paused: false, containerIds: [name] } });

  // A subsequent monitor tick can restore the project once Docker works again.
  docker.startContainers = start;
  await reconcileFullBackups(db);
  assert.ok(docker.running.has(name));
  assert.deepEqual(pending(), {});
  assert.equal(getFullBackup(job.id, db)?.state, "failed", "a failed backup does not become a usable backup");
});

async function prepareProjectRestore() {
  const { getDatabase } = await import("../src/config/database");
  const db = getDatabase();
  const id = Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type) VALUES ('Shop', 'github')").run().lastInsertRowid);
  docker.running.add(expectedComposeProjectName({ composeName: `${id}-${slugify("Shop")}` }));
  const job = await startFullBackup(PASS, db);
  await until(() => getFullBackup(job.id, db)?.state === "done" || null, "the backup");
  const file = fullBackupFile(job.id, db);
  assert.ok(file);
  await receiveUpload(fs.createReadStream(file.path), file.size);
  const preview = await inspectFull(PASS, db);
  restoreDeps.launchHostRestore = async () => undefined;
  await confirmFull({ previewId: preview.previewId, passphrase: PASS, mode: "recover", confirm: preview.confirmName }, db);
  db.exec("DELETE FROM projects");
  return db;
}

async function waitForRestore() {
  return until(async () => {
    const status = await restoreStatus();
    return status.finish && !status.finish.running ? status.finish : null;
  }, "the project restore");
}

for (const throws of [false, true]) {
  test(`a destination start ${throws ? "exception" : "failure"} keeps verified data and resumes without importing twice`, async () => {
    const db = await prepareProjectRestore();
    restoreDeps.deploy = async () => {
      if (throws) throw new Error("destination disk unavailable");
      return { ok: false, output: "destination disk unavailable" };
    };
    await finishProjects(PASS, db);
    const failed = await waitForRestore();
    assert.equal(failed.outcomes[0]?.state, "failed");
    assert.match(failed.outcomes[0]?.message ?? "", /destination disk unavailable/);
    const plan = readPlan();
    assert.ok(plan?.projects[0]?.imported);
    const importedId = plan.projects[0].imported.projectId;
    assert.equal(getInstance(importedId)?.paused, true);
    assert.ok(fs.existsSync(path.join(currentVolumeRoots().containerDataRoot, "restore", "parts", "parts", plan.projects[0].file)));

    restoreDeps.deploy = async (projectId) => { assert.equal(projectId, importedId); return { ok: true, output: "" }; };
    await finishProjects(PASS, db);
    const finished = await waitForRestore();
    assert.equal(finished.outcomes[0]?.state, "done", finished.outcomes[0]?.message ?? "");
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM projects").get() as { n: number }).n, 1);
    assert.equal(readPlan(), null);
  });
}

test("a routing failure keeps the restore resumable without deploying completed projects again", async () => {
  const db = await prepareProjectRestore();
  let deploys = 0;
  restoreDeps.deploy = async () => { deploys += 1; return { ok: true, output: "" }; };
  restoreDeps.publish = async () => { throw new Error("nginx config rejected"); };
  await finishProjects(PASS, db);
  const failed = await waitForRestore();
  assert.equal(failed.outcomes[0]?.state, "failed");
  assert.match(failed.outcomes[0]?.message ?? "", /routing failed/);
  assert.equal(readPlan()?.projects[0]?.completed, true);
  restoreDeps.publish = async () => undefined;
  await finishProjects(PASS, db);
  const finished = await waitForRestore();
  assert.equal(finished.outcomes[0]?.state, "done");
  assert.equal(deploys, 1);
  assert.equal(readPlan(), null);
});

test("a missing project archive is a failed restore, never an already-restored project", async () => {
  const db = await prepareProjectRestore();
  const plan = readPlan();
  assert.ok(plan?.projects[0]);
  fs.rmSync(path.join(currentVolumeRoots().containerDataRoot, "restore", "parts", "parts", plan.projects[0].file));
  await finishProjects(PASS, db);
  const failed = await waitForRestore();
  assert.equal(failed.outcomes[0]?.state, "failed");
  assert.match(failed.outcomes[0]?.message ?? "", /archive is missing/);
  assert.ok(readPlan());
});
