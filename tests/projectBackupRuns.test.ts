import { legacyProjectInsert } from "./helpers/instances";
import { after, afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import type { Database } from "better-sqlite3";
import app from "../src/app";
import { closeDatabase, initializeDatabase } from "../src/config/database";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { projectBackupFile, scheduledBackupsDir } from "../src/modules/backup/backupFiles";
import {
  DEFAULT_PROJECT_SCHEDULE, projectBackupKey, projectBackupRun, projectBackupSchedule, queueDueProjectBackup, queueProjectBackupNow, saveProjectBackupSchedule,
} from "../src/modules/backup/projectBackupRuns";
import { pruneProjectBackups } from "../src/modules/backup/scheduledBackups";
import { queueBackupNow } from "../src/modules/backup/scheduledRuns";
import { backupSettingsInput, nextBackupSlot, saveBackupSettings } from "../src/modules/backup/scheduledSettings";
import { isProjectBackupKey } from "../src/modules/backup/backblaze";

const passphrase = "project-schedule-passphrase-123";
let db: Database;

beforeEach(() => {
  db = initializeDatabase();
  db.exec("DELETE FROM project_backup_runs; DELETE FROM project_backup_schedules; DELETE FROM scheduled_backup_runs; DELETE FROM scheduled_backup_settings; DELETE FROM full_backups; DELETE FROM projects");
});
afterEach(() => closeDatabase());
after(() => closeDatabase());

function project(name: string): number {
  return Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type) VALUES (?, 'github')").run(name).lastInsertRowid);
}
const withPassphrase = () => saveBackupSettings(db, backupSettingsInput.parse({ passphrase }), Date.now());
const daily = { enabled: true, timeUtc: "04:30", weekday: null, keepCount: 2 };

test("a project has no schedule until one is saved, and an enabled schedule needs the archive passphrase", () => {
  const id = project("Shop");
  assert.deepEqual(projectBackupSchedule(db, id), DEFAULT_PROJECT_SCHEDULE);
  assert.throws(() => saveProjectBackupSchedule(db, id, daily, Date.now()), /passphrase/);
  assert.throws(() => saveProjectBackupSchedule(db, 9999, daily, Date.now()), /does not exist/);
  withPassphrase();
  const now = Date.UTC(2026, 0, 5, 3, 0);
  const saved = saveProjectBackupSchedule(db, id, daily, now);
  assert.equal(saved.nextRun, nextBackupSlot(now, "04:30", null));
  assert.equal(saved.keepCount, 2);
  const weekly = saveProjectBackupSchedule(db, id, { ...daily, weekday: 3 }, now);
  assert.equal(new Date(weekly.nextRun!).getUTCDay(), 3);
  assert.equal(saveProjectBackupSchedule(db, id, { ...daily, enabled: false }, now).nextRun, null);
});

test("a due project schedule queues one run at a time, advances its slot, and waits for an instance backup", () => {
  withPassphrase();
  const first = project("First");
  const second = project("Second");
  const now = Date.UTC(2026, 0, 5, 3, 0);
  saveProjectBackupSchedule(db, first, daily, now);
  saveProjectBackupSchedule(db, second, daily, now);
  const due = nextBackupSlot(now, "04:30", null);
  assert.equal(queueDueProjectBackup(db, due - 1), null);

  const instance = queueBackupNow(db, "configuration", due);
  assert.equal(queueDueProjectBackup(db, due + 1), null, "an instance backup goes first");
  db.prepare("UPDATE scheduled_backup_runs SET archive_state = 'done' WHERE id = ?").run(instance.id);

  const run = queueDueProjectBackup(db, due + 1);
  assert.ok(run);
  assert.equal(run.instance_id, first);
  assert.equal(run.scheduled_for, due);
  assert.equal(run.upload_state, "disabled", "no offsite destination is configured");
  assert.equal(projectBackupSchedule(db, first).nextRun, due + 86_400_000);
  assert.equal(queueDueProjectBackup(db, due + 2), null, "one project archive at a time");
  assert.throws(() => queueProjectBackupNow(db, second, due + 2), /Another project backup/);

  db.prepare("UPDATE project_backup_runs SET archive_state = 'done' WHERE id = ?").run(run.id);
  assert.equal(queueDueProjectBackup(db, due + 3)?.instance_id, second, "the other due project follows");
});

test("changing a schedule cancels its queued automatic run, and deleting the project keeps its runs", () => {
  withPassphrase();
  const id = project("Shop");
  const now = Date.UTC(2026, 0, 5, 3, 0);
  saveProjectBackupSchedule(db, id, daily, now);
  const run = queueDueProjectBackup(db, nextBackupSlot(now, "04:30", null) + 1);
  assert.ok(run);
  saveProjectBackupSchedule(db, id, { ...daily, timeUtc: "05:00" }, now);
  assert.equal(projectBackupRun(db, run.id)?.archive_state, "canceled");
  db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  assert.equal(db.prepare("SELECT COUNT(*) FROM project_backup_schedules").pluck().get(), 0);
  assert.equal(projectBackupRun(db, run.id)?.project_name, "Shop");
});

test("retention keeps each project's newest archives and pins one awaiting upload", () => {
  withPassphrase();
  const shop = project("Shop");
  const blog = project("Blog");
  saveProjectBackupSchedule(db, shop, { ...daily, enabled: false, keepCount: 1 }, Date.now());
  fs.mkdirSync(scheduledBackupsDir(), { recursive: true });
  const make = (projectId: number, time: number, upload: string) => {
    const run = queueProjectBackupNow(db, projectId, time);
    fs.writeFileSync(projectBackupFile(projectId, run.id), "archive fixture");
    db.prepare("UPDATE project_backup_runs SET archive_state = 'done', size = 15, finished_at = ?, upload_state = ? WHERE id = ?").run(time, upload, run.id);
    return run;
  };
  const pinned = make(shop, 10, "pending");
  const old = make(shop, 20, "done");
  const newest = make(shop, 30, "disabled");
  const blogRun = make(blog, 15, "disabled");
  pruneProjectBackups(db, 40);
  assert.equal(projectBackupRun(db, old.id)?.pruned_at, 40);
  assert.ok(!fs.existsSync(projectBackupFile(shop, old.id)));
  assert.ok(fs.existsSync(projectBackupFile(shop, pinned.id)));
  assert.ok(fs.existsSync(projectBackupFile(shop, newest.id)));
  assert.equal(projectBackupRun(db, blogRun.id)?.pruned_at, null, "another project's archives are counted on their own");
});

test("project archive keys are accepted only in their own project's folder", () => {
  const id = "0b8a3d4e-5f60-4718-9a2b-3c4d5e6f7a8b";
  const instance = "1c2d3e4f-5a6b-4c7d-8e9f-a0b1c2d3e4f5";
  const key = projectBackupKey("backups/prod", instance, 12, id);
  assert.equal(key, `backups/prod/${instance}/projects/12/stackport-project-12-${id}.spbackup`);
  assert.equal(isProjectBackupKey("backups/prod", key), true);
  assert.equal(isProjectBackupKey("backups/other", key), false);
  assert.equal(isProjectBackupKey("backups/prod", key.replace("/projects/12/", "/projects/13/")), false);
  assert.equal(isProjectBackupKey("backups/prod", key.replace("/projects/12/", "/projects/12/../")), false);
  assert.equal(isProjectBackupKey("", projectBackupKey("", instance, 3, id)), true);
});

test("the project backup routes need a session, validate input, and never start a restore over an existing name", async () => {
  withPassphrase();
  const id = project("Shop");
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/backup/scheduled`;
  const token = issueAuthToken("admin");
  const call = (route: string, method = "GET", body?: unknown) => fetch(base + route, {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-requested-with": "stackport" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  try {
    assert.equal((await fetch(`${base}/project-backups`)).status, 401);
    assert.equal((await call(`/projects/${id}/schedule`, "PUT", { ...daily, keepCount: 0 })).status, 400);
    assert.equal((await call("/projects/abc/schedule", "PUT", daily)).status, 404);
    const saved = await call(`/projects/${id}/schedule`, "PUT", daily);
    assert.equal(saved.status, 200);
    const status = await (await call("/project-backups")).json() as { schedules: { projectId: number; enabled: boolean }[]; runs: unknown[] };
    assert.deepEqual(status.schedules.map(({ projectId, enabled }) => ({ projectId, enabled })), [{ projectId: id, enabled: true }]);
    const queued = await call(`/projects/${id}/run`, "POST");
    assert.equal(queued.status, 202);
    const run = await queued.json() as { id: string; archiveState: string };
    assert.equal(run.archiveState, "queued");
    assert.equal((await call(`/projects/${id}/run`, "POST")).status, 409);
    assert.equal((await call(`/project-runs/${run.id}/download`)).status, 404);
    assert.equal((await call(`/project-runs/${run.id}/restore`, "POST", { name: "Copy" })).status, 404, "an archive that is not done cannot be restored");
    db.prepare("UPDATE project_backup_runs SET archive_state = 'done', size = 1 WHERE id = ?").run(run.id);
    assert.equal((await call(`/project-runs/${run.id}/restore`, "POST", { name: "shop" })).status, 409);
    assert.equal(projectBackupRun(db, run.id)?.restore_state, null);
  } finally { server.close(); }
});
