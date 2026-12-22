import { legacyProjectInsert } from "./helpers/instances";
import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { closeDatabase, getDatabase, initializeDatabase } from "../src/config/database";
import {
  listProjectBackupSettings, parseProjectBackupSettings, projectBackupSettings, ProjectBackupSettingsError, saveProjectBackupSettings,
} from "../src/modules/backup/projectBackupSettings";

beforeEach(() => {
  initializeDatabase();
  getDatabase().exec("DELETE FROM project_backup_copy_modes; DELETE FROM projects;");
});
after(() => closeDatabase());

const project = (name: string): number => Number(legacyProjectInsert(getDatabase(), "INSERT INTO projects (name, source_type) VALUES (?, 'github')").run(name).lastInsertRowid);

test("a project without settings is copied from a snapshot", () => {
  const id = project("Default");
  assert.deepEqual(projectBackupSettings(getDatabase(), id), { copyMode: "snapshot", dumpService: null, dumpCommand: null });
  assert.deepEqual(listProjectBackupSettings(getDatabase()), [{ projectId: id, projectName: "Default", copyMode: "snapshot", dumpService: null, dumpCommand: null }]);
});

test("the snapshot mode can be saved, and every earlier mode still can", () => {
  const id = project("Modes");
  const db = getDatabase();
  for (const copyMode of ["verified", "live", "stop", "snapshot"] as const) {
    saveProjectBackupSettings(db, id, parseProjectBackupSettings({ copyMode }));
    assert.equal(projectBackupSettings(db, id).copyMode, copyMode);
  }
  assert.throws(() => db.prepare("UPDATE project_backup_copy_modes SET copy_mode = 'paused' WHERE instance_id = ?").run(id), /CHECK/);
});

test("a saved copy mode is read back and replaced on a second save", () => {
  const id = project("Postgres");
  const db = getDatabase();
  saveProjectBackupSettings(db, id, parseProjectBackupSettings({ copyMode: "dump", dumpService: " db ", dumpCommand: " pg_dump app " }));
  assert.deepEqual(projectBackupSettings(db, id), { copyMode: "dump", dumpService: "db", dumpCommand: "pg_dump app" });
  saveProjectBackupSettings(db, id, parseProjectBackupSettings({ copyMode: "live" }));
  assert.deepEqual(projectBackupSettings(db, id), { copyMode: "live", dumpService: null, dumpCommand: null });
});

test("dump mode needs a valid service and a one-line command", () => {
  assert.throws(() => parseProjectBackupSettings({ copyMode: "dump", dumpCommand: "pg_dump app" }), /service that runs the dump/);
  assert.throws(() => parseProjectBackupSettings({ copyMode: "dump", dumpService: "db" }), /standard output/);
  assert.throws(() => parseProjectBackupSettings({ copyMode: "dump", dumpService: "../db", dumpCommand: "pg_dump" }), /Compose service name/);
  assert.throws(() => parseProjectBackupSettings({ copyMode: "dump", dumpService: "db", dumpCommand: "pg_dump\nrm -rf /" }), /one line/);
  assert.throws(() => parseProjectBackupSettings({ copyMode: "freeze" }), ProjectBackupSettingsError);
  assert.throws(() => parseProjectBackupSettings({ copyMode: "live", extra: true }), ProjectBackupSettingsError);
});

test("saving for a missing project fails, and deleting a project removes its settings", () => {
  const db = getDatabase();
  assert.throws(() => saveProjectBackupSettings(db, 999_999, { copyMode: "stop" }), (error: unknown) => error instanceof ProjectBackupSettingsError && error.status === 404);
  const id = project("Short lived");
  saveProjectBackupSettings(db, id, { copyMode: "stop" });
  db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  assert.equal(db.prepare("SELECT COUNT(*) FROM project_backup_copy_modes").pluck().get(), 0);
});
