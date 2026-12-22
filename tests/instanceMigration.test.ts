import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { runMigrations, MIGRATIONS } from "../src/migrations";
import { InstanceMigrationPreflightError } from "../src/migrations/046_project_instances";
import { createLegacyDatabase } from "./helpers/legacyDatabase";

type Db = ReturnType<typeof createLegacyDatabase>;

function insert(db: Db, row: Record<string, unknown>): number {
  const columns = Object.keys(row);
  return Number(db.prepare(`INSERT INTO projects (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...Object.values(row)).lastInsertRowid);
}

/** A root with a shared-env child and an independent child, an unrelated project, and a paused one, as the flat table held them. */
function seedFlat(db: Db) {
  const root = insert(db, { name: "Shop", source_type: "github", github_repo: "acme/shop", auto_deploy_branch: "main", group_name: "Customer", classification_json: JSON.stringify({ purpose: "Store", environment: "production", tags: ["web"] }), deploy_trigger: "poller" });
  const shared = insert(db, { name: "Shop feature a", source_type: "github", github_repo: "acme/shop", auto_deploy_branch: "feature/a", group_name: "Customer", classification_json: JSON.stringify({ purpose: "Store", environment: "staging", tags: ["web"] }), branch_parent_id: root, branch_share_env: 1, branch_comment: 1 });
  const independent = insert(db, { name: "Shop feature b", source_type: "github", github_repo: "acme/shop", auto_deploy_branch: "feature/b", group_name: "Customer", classification_json: JSON.stringify({ purpose: "Store", environment: null, tags: ["web"] }), branch_parent_id: root, branch_share_env: 0 });
  const upload = insert(db, { name: "Docs", source_type: "upload", paused: 1 });
  db.prepare("INSERT INTO project_env_files (project_id, relative_path, variables_json) VALUES (?, '.env', ?)").run(root, "[\"ciphertext-root\"]");
  db.prepare("INSERT INTO project_deployments (project_id, commit_sha, status) VALUES (?, 'abc', 'active')").run(shared);
  return { root, shared, independent, upload };
}

function withDatabaseFile<T>(run: (file: string, db: Db) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stackport-046-"));
  const file = path.join(dir, "db.sqlite");
  const db = createLegacyDatabase(file);
  try { return run(file, db); } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test("046 keeps every legacy ID, folder, Compose name and history, and turns children into secondary instances", () => {
  withDatabaseFile((file, db) => {
    const { root, shared, independent, upload } = seedFlat(db);
    runMigrations(db, MIGRATIONS);
    const instance = (id: number) => db.prepare("SELECT * FROM project_instances WHERE id = ?").get(id) as Record<string, unknown>;
    for (const id of [root, shared, independent, upload]) assert.ok(instance(id), `instance ${id} keeps its ID`);
    assert.equal(instance(root)["compose_name"], `${root}-shop`);
    assert.equal(instance(shared)["compose_name"], `${shared}-shop-feature-a`, "a branch keeps the Compose name it already ran under");
    assert.equal(instance(shared)["deploy_folder"], `${shared}-shop-feature-a`);
    assert.equal(instance(shared)["project_id"], root);
    assert.equal(instance(shared)["env_mode"], "shared_primary");
    assert.equal(instance(independent)["env_mode"], "independent");
    assert.equal(instance(shared)["environment"], "staging");
    assert.equal(instance(shared)["comment_on_pull_request"], 1);
    assert.equal(instance(upload)["paused"], 1);
    const projects = db.prepare("SELECT id, primary_instance_id, classification_json FROM projects ORDER BY id").all() as { id: number; primary_instance_id: number; classification_json: string | null }[];
    assert.deepEqual(projects.map((p) => [p.id, p.primary_instance_id]), [[root, root], [upload, upload]], "only roots become projects, each with its own instance as primary");
    assert.deepEqual(JSON.parse(String(projects[0].classification_json)), { purpose: "Store", environment: null, tags: ["web"] }, "the environment moved to the instance");
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM instance_deployments WHERE instance_id = ?").get(shared) as { n: number }).n, 1, "history stays with its instance");
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM project_env_files WHERE instance_id = ?").get(root) as { n: number }).n, 1);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    const next = Number(db.prepare("INSERT INTO projects (name, source_type) VALUES ('New', 'upload')").run().lastInsertRowid);
    assert.ok(next > Math.max(root, shared, independent, upload), "new project IDs stay above every legacy ID");
    assert.ok(fs.readdirSync(path.dirname(file)).some((name) => name.includes("before-migration")), "a safety snapshot of the old database is written first");
  });
});

test("046 is a no-op when run again, and enforces the instance invariants afterwards", () => {
  withDatabaseFile((_file, db) => {
    const { root, shared } = seedFlat(db);
    runMigrations(db, MIGRATIONS);
    const before = db.prepare("SELECT COUNT(*) AS n FROM project_instances").get();
    runMigrations(db, MIGRATIONS);
    assert.deepEqual(db.prepare("SELECT COUNT(*) AS n FROM project_instances").get(), before);
    assert.throws(() => db.prepare("DELETE FROM project_instances WHERE id = ?").run(root), /primary instance/, "a primary is deleted with its project only");
    assert.throws(() => db.prepare("UPDATE project_instances SET env_mode = 'shared_primary' WHERE id = ?").run(root), /./, "the primary cannot share another instance's env");
    db.prepare("DELETE FROM project_instances WHERE id = ?").run(shared);
    db.prepare("DELETE FROM projects WHERE id = ?").run(root);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM project_instances WHERE project_id = ?").get(root) as { n: number }).n, 0, "deleting a project cascades to its instances");
  });
});

test("046 fails closed before changing anything when a child differs from its root", () => {
  withDatabaseFile((_file, db) => {
    const root = insert(db, { name: "Shop", source_type: "github", github_repo: "acme/shop" });
    insert(db, { name: "Shop child", source_type: "github", github_repo: "acme/other", branch_parent_id: root });
    assert.throws(() => runMigrations(db, MIGRATIONS), (error: unknown) => error instanceof InstanceMigrationPreflightError && /github_repo/.test(error.message));
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'projects' AND sql LIKE '%branch_parent_id%'").get(), "the flat table is untouched");
  });
});
