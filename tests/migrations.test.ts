import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import Database from "better-sqlite3";
import { closeDatabase, getDatabase, initializeDatabase } from "../src/config/database";
import { MIGRATIONS, runMigrations, schemaVersion, type Migration } from "../src/migrations";
import { config } from "../src/config/env";
import { createLegacyDatabase, legacySnapshot } from "./helpers/legacyDatabase";

test("migration 007 preserves an existing 006 identity/preferences/subscriptions and older code can still use its tables", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "stackport-migration006-"));
  const fixture = path.join(scratch, "legacy.sqlite");
  fs.writeFileSync(fixture, legacySnapshot());
  const legacy = new Database(fixture);
  try {
    legacy.exec("DROP TABLE push_deliveries; DROP TABLE push_events; ALTER TABLE projects DROP COLUMN health_incident_key; ALTER TABLE projects DROP COLUMN health_probe_started_at_ms;");
    legacy.pragma("user_version = 6");
    legacy.prepare("INSERT INTO push_config (id,enabled,subject,events_json,vapid_public_key,vapid_private_key_enc) VALUES (1,1,?,?,?,?)")
      .run("mailto:operator@example.com", '{"health_check":false}', "preserved-public", "preserved-encrypted-private");
    legacy.prepare("INSERT INTO push_subscriptions (endpoint,p256dh,auth,label) VALUES ('https://fcm.googleapis.com/migration','p256','auth','Laptop')").run();
    const before = legacy.prepare("SELECT * FROM push_config").get();
    runMigrations(legacy); runMigrations(legacy);
    assert.equal(schemaVersion(legacy), Math.max(...MIGRATIONS.map((migration) => migration.id)), "brought to the latest migration, however many follow 007");
    assert.deepEqual(legacy.prepare("SELECT * FROM push_config").get(), before);
    assert.equal((legacy.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").get() as { n: number }).n, 1);
    runMigrations(legacy, MIGRATIONS.filter((migration) => migration.id <= 6));
    legacy.prepare("INSERT INTO notification_logs (subject,result) VALUES ('older-code-email','ok')").run();
    assert.equal((legacy.prepare("SELECT channel FROM notification_logs WHERE subject='older-code-email'").get() as { channel: string }).channel, "email");
    assert.ok(legacy.prepare("SELECT name FROM sqlite_master WHERE name='idx_push_deliveries_due'").get());
  } finally { legacy.close(); closeDatabase(); fs.rmSync(scratch, { recursive: true, force: true }); }
});

function schema(): string[] {
  return (getDatabase()
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name")
    .all() as { type: string; name: string; sql: string }[])
    .map((row) => `${row.type} ${row.name}: ${row.sql}`);
}

test("initializing an already-migrated database changes nothing", () => {
  initializeDatabase();
  const first = schema();
  closeDatabase();
  initializeDatabase();
  assert.deepEqual(schema(), first);
  closeDatabase();
});

function projectColumns(): string[] {
  return ["projects", "project_instances"].flatMap((table) => (getDatabase().prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown }[])
    .map((c) => `${table}.${c.name} ${c.type} ${c.notnull} ${String(c.dflt_value)}`))
    .sort();
}

test("a database missing later columns is brought up to date", () => {
  const fresh = (() => { initializeDatabase(); const columns = projectColumns(); closeDatabase(); return columns; })();
  fs.rmSync(config.sqlitePath, { force: true });
  // Columns added by recent releases: an install from before them must gain them on boot, and then move to the instance model.
  const legacy = createLegacyDatabase(config.sqlitePath);
  legacy.exec("DROP INDEX IF EXISTS idx_projects_hook_public_id");
  for (const column of ["group_name", "deploy_trigger", "pending_deploy_sha", "hook_public_id"]) {
    legacy.exec(`ALTER TABLE projects DROP COLUMN ${column}`);
  }
  legacy.pragma("user_version = 0");
  legacy.close();
  initializeDatabase();
  assert.deepEqual(projectColumns(), fresh);
  closeDatabase();
});

// Rollback puts the previous release's code back on the migrated database, so a
// migration that removes or renames something old code reads would strand the
// server. New migrations may only add. The two drops below predate this rule and
// only removed columns that no released code reads any more.
// Migration 046 (project instances) is the one deliberate exception: it replaces the flat projects table with projects and instances, renames the
// runtime tables' project_id columns, and cannot be rolled back. It writes a verified snapshot beside the database first (<db>.before-migration-046.bak),
// and the release notes say that rolling back means restoring that snapshot.
const BREAKING_MIGRATIONS = ["046_project_instances.ts"];

const GRANDFATHERED = [
  "ALTER TABLE vps_providers DROP COLUMN api_key_enc",
  "ALTER TABLE notification_config DROP COLUMN api_key_enc",
];

test("migrations only add to the schema", () => {
  const migrationsDir = path.join(__dirname, "../src/migrations");
  const source = [
    path.join(__dirname, "../src/config/database.ts"),
    ...fs.readdirSync(migrationsDir).map((file) => path.join(migrationsDir, file)),
  ].map((file) => fs.readFileSync(file, "utf8")).join("\n");
  const checked = [
    path.join(__dirname, "../src/config/database.ts"),
    ...fs.readdirSync(migrationsDir).filter((file) => !BREAKING_MIGRATIONS.includes(file)).map((file) => path.join(migrationsDir, file)),
  ].map((file) => fs.readFileSync(file, "utf8")).join("\n");
  const offending = checked
    .split("\n")
    .map((line, index) => ({ line: line.trim(), number: index + 1 }))
    .filter(({ line }) => /\b(DROP\s+(TABLE|COLUMN)|RENAME\s+(TO|COLUMN))\b/i.test(line))
    .filter(({ line }) => !GRANDFATHERED.some((allowed) => line.includes(allowed)));
  assert.deepEqual(offending, [], "A migration drops or renames schema. Old code must still run on the new database for rollback to work.");

  const notNullWithoutDefault = source
    .split("\n")
    .filter((line) => /ADD COLUMN/i.test(line) && /NOT NULL/i.test(line) && !/DEFAULT/i.test(line));
  assert.deepEqual(notNullWithoutDefault, [], "ADD COLUMN ... NOT NULL needs a DEFAULT, or old code inserting rows will fail.");
});

test("a fresh database ends at the latest migration", () => {
  const db = initializeDatabase();
  assert.equal(schemaVersion(db), Math.max(...MIGRATIONS.map((m) => m.id)));
  closeDatabase();
});

test("Hostinger keeps the latest token across upgrade, rollback and re-upgrade", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "stackport-migration038-"));
  const fixture = path.join(scratch, "legacy.sqlite");
  fs.writeFileSync(fixture, legacySnapshot());
  const legacy = new Database(fixture);
  try {
    legacy.exec("DROP TRIGGER hostinger_legacy_token_update; ALTER TABLE hostinger_settings DROP COLUMN credential_id");
    legacy.pragma("user_version = 37");
    legacy.prepare("INSERT INTO credentials (type, alias, secret_enc) VALUES ('api_key', 'hostinger-api', 'unrelated-key')").run();
    legacy.prepare("UPDATE hostinger_settings SET enabled = 1, vps_id = 1234, token_enc = 'legacy-ciphertext' WHERE id = 1").run();
    runMigrations(legacy);
    runMigrations(legacy);
    const currentHostinger = legacy.prepare(`SELECT h.enabled, h.vps_id, h.token_enc, c.type, c.alias, c.secret_enc
      FROM hostinger_settings h LEFT JOIN credentials c ON c.id = h.credential_id`);
    assert.deepEqual(currentHostinger.get(), {
      enabled: 1, vps_id: 1234, token_enc: "legacy-ciphertext", type: "hostinger", alias: "hostinger-api-2", secret_enc: "legacy-ciphertext",
    });
    const previousVersion = MIGRATIONS.filter(({ id }) => id <= 37);
    runMigrations(legacy, previousVersion);
    const legacySave = legacy.prepare(`UPDATE hostinger_settings SET enabled = ?, token_enc = ?, vps_id = ?,
      usage_json = NULL, usage_error = NULL, revision = revision + 1 WHERE id = 1`);
    legacySave.run(1, "replacement-ciphertext", 4321);
    runMigrations(legacy);
    const replacement = currentHostinger.get() as { token_enc: string; secret_enc: string; enabled: number; vps_id: number; type: string };
    assert.equal(replacement.token_enc, "replacement-ciphertext");
    assert.equal(replacement.secret_enc, "replacement-ciphertext");
    assert.equal(replacement.vps_id, 4321);
    assert.equal(replacement.enabled, 1);
    assert.equal(replacement.type, "hostinger");

    legacySave.run(0, null, null);
    assert.deepEqual(currentHostinger.get(), { enabled: 0, vps_id: null, token_enc: null, secret_enc: null, type: null, alias: null });
    assert.equal(legacy.prepare("SELECT count(*) FROM credentials WHERE type = 'api_key'").pluck().get(), 1);
    assert.equal(legacy.prepare("SELECT count(*) FROM credentials WHERE type = 'hostinger'").pluck().get(), 2);
  } finally {
    legacy.close();
    closeDatabase();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test("migration 039 preserves the token last entered after rollback from the original 038", () => {
  const db = createLegacyDatabase();
  try {
    db.exec("DROP TRIGGER hostinger_legacy_token_update");
    db.pragma("user_version = 38");
    const generic = db.prepare("INSERT INTO credentials (type, alias, secret_enc) VALUES ('api_key', 'hostinger-preview', 'preview-ciphertext')").run();
    db.prepare("UPDATE hostinger_settings SET enabled = 1, credential_id = ?, token_enc = 'rollback-ciphertext' WHERE id = 1").run(generic.lastInsertRowid);
    runMigrations(db);
    assert.deepEqual(db.prepare(`SELECT c.type, c.secret_enc, h.token_enc FROM hostinger_settings h
      JOIN credentials c ON c.id = h.credential_id`).get(), {
      type: "hostinger", secret_enc: "rollback-ciphertext", token_enc: "rollback-ciphertext",
    });
    assert.equal(db.prepare("SELECT type FROM credentials WHERE id = ?").pluck().get(generic.lastInsertRowid), "api_key");
  } finally {
    db.close();
  }
});

test("migration ids are unique and increasing", () => {
  const ids = MIGRATIONS.map((m) => m.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
  assert.equal(new Set(ids).size, ids.length);
});

function recording(log: string[]): Migration[] {
  return [1, 2, 3].map((id) => ({
    id,
    name: `m${id}`,
    up: (db: Database.Database) => {
      log.push(`m${id}`);
      db.exec(`CREATE TABLE t${id} (x INTEGER)`);
    },
  }));
}

test("migrations run once each, in order", () => {
  const db = new Database(":memory:");
  const log: string[] = [];
  runMigrations(db, recording(log));
  runMigrations(db, recording(log));
  assert.deepEqual(log, ["m1", "m2", "m3"]);
  assert.equal(schemaVersion(db), 3);
  db.close();
});

test("only migrations newer than the database run", () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE t1 (x INTEGER)");
  db.pragma("user_version = 1");
  const log: string[] = [];
  runMigrations(db, recording(log));
  assert.deepEqual(log, ["m2", "m3"]);
  db.close();
});

test("a failing migration rolls back its changes and its version, and stops", () => {
  const db = new Database(":memory:");
  const log: string[] = [];
  const migrations = recording(log);
  migrations[1] = {
    id: 2,
    name: "broken",
    up: (d) => {
      d.exec("CREATE TABLE half_done (x INTEGER)");
      throw new Error("boom");
    },
  };
  assert.throws(() => runMigrations(db, migrations), /boom/);
  assert.equal(schemaVersion(db), 1);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
  assert.equal(tables.includes("half_done"), false);
  assert.deepEqual(log, ["m1"], "nothing after the failure runs");
  db.close();
});

test("a database newer than the code is left alone (after stackport rollback)", () => {
  const db = new Database(":memory:");
  db.pragma("user_version = 99");
  const log: string[] = [];
  assert.doesNotThrow(() => runMigrations(db, recording(log)));
  assert.deepEqual(log, []);
  assert.equal(schemaVersion(db), 99);
  db.close();
});

test("a second process sees migrations the first applied and skips them", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stackport-mig-")), "db.sqlite");
  const first = new Database(file);
  const second = new Database(file);
  const log: string[] = [];
  runMigrations(first, recording(log));
  runMigrations(second, recording(log));
  assert.deepEqual(log, ["m1", "m2", "m3"]);
  first.close();
  second.close();
});

test("an install from before the migration runner is brought to the latest version", () => {
  fs.rmSync(config.sqlitePath, { force: true });
  // What a released install looks like: baseline schema, no migrations recorded.
  const legacy = createLegacyDatabase(config.sqlitePath);
  legacy.exec("ALTER TABLE project_deployments DROP COLUMN rolled_back_at");
  legacy.pragma("user_version = 0");
  legacy.close();

  const upgraded = initializeDatabase();
  const cols = (upgraded.prepare("PRAGMA table_info(instance_deployments)").all() as { name: string }[]).map((c) => c.name);
  assert.ok(cols.includes("rolled_back_at"));
  assert.equal(schemaVersion(upgraded), Math.max(...MIGRATIONS.map((m) => m.id)));
  closeDatabase();
});
