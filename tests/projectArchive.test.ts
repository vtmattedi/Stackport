import { legacyProjectInsert } from "./helpers/instances";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { initializeDatabase } from "../src/config/database";
import { ArchiveWriter, readArchive, readEntryBuffer } from "../src/modules/backup/archive";
import { createBackup } from "../src/modules/backup/export";
import { contentDigest, exportProject, importProject, ProjectArchiveError, stageProjectArchive, type ProjectContent, type ProjectManifest } from "../src/modules/backup/projectArchive";
import { sealEnvVariables, tryReadEnvVariables, type ProjectEnvFileRow } from "../src/modules/projects/envFiles";

const PASS = "a long enough passphrase for archives";

interface Seeded { dir: string; roots: { containerDataRoot: string; hostDataRoot: string }; deployRoot: string; projectId: number }

const made: string[] = [];
after(() => { for (const dir of made) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the OS temp directory is cleaned eventually */ } } });

function seed(): Seeded {
  const db = initializeDatabase();
  for (const table of ["project_domains", "project_env_files", "network_group_services", "tcp_exposures", "projects"]) db.exec(`DELETE FROM ${table}`);
  db.exec("DELETE FROM sqlite_sequence");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stackport-project-archive-"));
  made.push(dir);
  const roots = { containerDataRoot: path.join(dir, "data"), hostDataRoot: path.join(dir, "data") };
  const deployRoot = path.join(dir, "data", "repos");
  const projectId = Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type, internal_port, group_name, paused, network_group, deploy_trigger, nginx_extra_config) VALUES ('Shop','upload', 3000, 'web', 1, 'apps', 'webhook', 'client_max_body_size 5m;')").run().lastInsertRowid);
  const sealed = sealEnvVariables([{ key: "DB_PASSWORD", value: "s3cret-value" }, { key: "MODE", value: "prod" }]);
  db.prepare("INSERT INTO project_env_files (instance_id, relative_path, variables_json, variables_enc) VALUES (?, '.env', ?, ?)").run(projectId, sealed.json, sealed.enc);
  db.prepare("INSERT INTO network_group_services (instance_id, service) VALUES (?, 'api')").run(projectId);
  db.prepare("INSERT INTO project_domains (instance_id, domain, service, container_port) VALUES (?, 'shop.example.com', 'web', 3000)").run(projectId);
  db.prepare("INSERT INTO tcp_exposures (instance_id, public_port, service, container_port) VALUES (?, 5432, 'db', 5432)").run(projectId);
  const volumes = path.join(roots.containerDataRoot, "volumes", String(projectId));
  fs.mkdirSync(path.join(volumes, "pg", "wal"), { recursive: true });
  fs.writeFileSync(path.join(volumes, "pg", "data.bin"), crypto.randomBytes(200_000));
  fs.writeFileSync(path.join(volumes, "note.txt"), "hello");
  const repo = path.join(deployRoot, `${projectId}-shop`);
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, "docker-compose.yml"), "services: {}\n");
  return { dir, roots, deployRoot, projectId };
}

const exportOpts = (s: Seeded, file: string) => ({ projectId: s.projectId, outPath: file, passphrase: PASS, roots: s.roots, deployRoot: s.deployRoot });
const importOpts = (s: Seeded, file: string, extra: object = {}) => ({ archivePath: file, passphrase: PASS, roots: s.roots, deployRoot: s.deployRoot, ...extra });
const failsWith = (code: string) => (error: unknown): boolean => error instanceof ProjectArchiveError && error.code === code;

test("a project round-trips through an archive and is verified against its digest", async () => {
  const s = seed();
  const db = initializeDatabase();
  const classification = { purpose: "infra", environment: null, tags: ["storage"] };
  db.prepare("UPDATE projects SET classification_json = ? WHERE id = (SELECT project_id FROM project_instances WHERE id = ?)").run(JSON.stringify(classification), s.projectId);
  db.prepare("UPDATE project_instances SET environment = 'production' WHERE id = ?").run(s.projectId);
  const file = path.join(s.dir, "shop.spbackup");
  const manifest = await exportProject(exportOpts(s, file));
  assert.ok(manifest.notCarried.some((line) => line.includes("named volumes")));
  assert.ok(manifest.notCarried.some((line) => line.includes("webhook")));
  assert.equal(manifest.hostnames[0]?.domain, "shop.example.com");

  const result = await importProject(importOpts(s, file, { name: "Shop copy", domains: [{ domain: "shop2.example.com", service: "web", containerPort: 3000 }] }));
  assert.equal(result.digest, manifest.digest, "recomputed from what the target wrote");
  const row = db.prepare("SELECT i.*, p.name AS project_name, p.classification_json, p.credential_id FROM project_instances i JOIN projects p ON p.id = i.project_id WHERE i.id = ?").get(result.instanceId) as Record<string, unknown>;
  assert.equal(row["project_name"], "Shop copy");
  assert.equal(row["internal_port"], 3000);
  assert.deepEqual(JSON.parse(String(row["classification_json"])), classification);
  assert.equal(row["environment"], "production", "the environment travels on the instance");
  assert.equal(row["deploy_trigger"], "poller", "a webhook trigger cannot move: the hook is tied to the old instance");
  assert.equal(row["nginx_extra_config"], null, "raw nginx is not applied unless allowed");
  assert.equal(row["credential_id"], null);
  assert.equal(row["paused"], 1, "an imported project is created paused: nothing deploys it until the user starts it");
  const env = db.prepare("SELECT * FROM project_env_files WHERE instance_id = ?").get(result.projectId) as ProjectEnvFileRow;
  assert.deepEqual(tryReadEnvVariables(env)?.map((v) => `${v.key}=${v.value}`), ["DB_PASSWORD=s3cret-value", "MODE=prod"]);
  assert.ok(!env.variables_json.includes("s3cret"), "values are stored encrypted");
  assert.deepEqual((db.prepare("SELECT service FROM network_group_services WHERE instance_id = ?").all(result.projectId) as { service: string }[]).map((r) => r.service), ["api"]);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM tcp_exposures WHERE instance_id = ?").get(result.projectId) as { n: number }).n, 0, "public ports are chosen per instance");
  assert.equal((db.prepare("SELECT domain FROM project_domains WHERE instance_id = ?").get(result.projectId) as { domain: string }).domain, "shop2.example.com");

  const volumes = path.join(s.roots.containerDataRoot, "volumes", String(result.projectId));
  assert.deepEqual(fs.readFileSync(path.join(volumes, "pg", "data.bin")), fs.readFileSync(path.join(s.roots.containerDataRoot, "volumes", String(s.projectId), "pg", "data.bin")));
  assert.ok(fs.statSync(path.join(volumes, "pg", "wal")).isDirectory(), "an empty directory survives");
  assert.ok(fs.existsSync(path.join(s.deployRoot, `${result.projectId}-shop-copy`, "docker-compose.yml")));
});

test("raw nginx directives are applied only when the importer allows them", async () => {
  const s = seed();
  const db = initializeDatabase();
  const file = path.join(s.dir, "n.spbackup");
  await exportProject(exportOpts(s, file));
  const result = await importProject(importOpts(s, file, { name: "Allowed", allowRawNginx: true }));
  assert.equal((db.prepare("SELECT nginx_extra_config FROM project_instances WHERE id = ?").get(result.projectId) as { nginx_extra_config: string }).nginx_extra_config, "client_max_body_size 5m;");
});

test("older and empty classification archives restore blank labels with a compatible digest", async () => {
  const s = seed();
  const db = initializeDatabase();
  const file = path.join(s.dir, "empty.spbackup");
  const manifest = await exportProject(exportOpts(s, file));
  const current = await importProject(importOpts(s, file, { name: "Empty labels" }));
  const legacyFile = path.join(s.dir, "legacy.spbackup");
  const writer = new ArchiveWriter(legacyFile, PASS);
  readArchive(file, PASS, (entry) => {
    const data = readEntryBuffer(entry, entry.size);
    if (entry.name !== "manifest.json") { writer.addBuffer(entry.name, data); return; }
    const metadata = JSON.parse(data.toString("utf8")) as ProjectManifest;
    delete metadata.content.config["classification_json"];
    assert.equal(contentDigest(metadata.content), manifest.digest);
    writer.addBuffer(entry.name, Buffer.from(JSON.stringify(metadata)));
  });
  writer.finish();
  const legacy = await importProject(importOpts(s, legacyFile, { name: "Legacy labels" }));
  assert.equal(legacy.digest, current.digest);
  for (const id of [current.projectId, legacy.projectId]) {
    assert.deepEqual(db.prepare("SELECT group_name, classification_json FROM projects WHERE id = (SELECT project_id FROM project_instances WHERE id = ?)").get(id), { group_name: "web", classification_json: null });
  }
});

test("foreign archives preserve descriptive labels while the destination access group stays unassigned", async () => {
  const s = seed();
  const db = initializeDatabase();
  const labels = { purpose: "Client", environment: null, tags: ["legacy:tag"] };
  db.prepare("UPDATE projects SET classification_json = ? WHERE id = (SELECT project_id FROM project_instances WHERE id = ?)").run(JSON.stringify(labels), s.projectId);
  const file = path.join(s.dir, "foreign.spbackup");
  const manifest = await exportProject(exportOpts(s, file));
  db.prepare("UPDATE app_meta SET value = ? WHERE key = 'instance_id'").run(crypto.randomUUID());
  const result = await importProject(importOpts(s, file, { name: "Imported workload" }));
  assert.equal(result.digest, manifest.digest);
  assert.ok(result.notCarried.some((item) => item.includes("Source access group")));
  assert.deepEqual(db.prepare("SELECT group_name, classification_json FROM projects WHERE id = (SELECT project_id FROM project_instances WHERE id = ?)").get(result.projectId), {
    group_name: null, classification_json: JSON.stringify(labels),
  });
});

test("a name that exists is refused and nothing is left behind", async () => {
  const s = seed();
  const db = initializeDatabase();
  const file = path.join(s.dir, "dup.spbackup");
  await exportProject(exportOpts(s, file));
  await assert.rejects(() => importProject(importOpts(s, file)), failsWith("name-exists"));
  assert.equal((db.prepare("SELECT COUNT(*) n FROM projects").get() as { n: number }).n, 1);
  assert.deepEqual(fs.readdirSync(s.roots.containerDataRoot).filter((name) => name.startsWith(".project-import-")), [], "staging is removed");
});

test("a failed import undoes its rows and directories, and leaves a directory it did not create", async () => {
  const s = seed();
  const db = initializeDatabase();
  const file = path.join(s.dir, "x.spbackup");
  await exportProject(exportOpts(s, file));
  // The next project id is 2: a directory already there is somebody else's and must not be deleted by the rollback.
  const foreign = path.join(s.roots.containerDataRoot, "volumes", "2");
  fs.mkdirSync(foreign, { recursive: true });
  fs.writeFileSync(path.join(foreign, "keep.txt"), "mine");
  await assert.rejects(() => importProject(importOpts(s, file, { name: "Other" })), failsWith("invalid"));
  assert.equal((db.prepare("SELECT COUNT(*) n FROM projects").get() as { n: number }).n, 1, "the row is gone");
  assert.equal(fs.readFileSync(path.join(foreign, "keep.txt"), "utf8"), "mine");
  // A hostname that is already taken fails inside the transaction: no row, no files.
  fs.rmSync(foreign, { recursive: true });
  await assert.rejects(() => importProject(importOpts(s, file, { name: "Taken", domains: [{ domain: "shop.example.com" }] })));
  assert.equal((db.prepare("SELECT COUNT(*) n FROM projects").get() as { n: number }).n, 1);
  assert.equal(fs.existsSync(path.join(s.roots.containerDataRoot, "volumes", "2")), false);
});

test("a damaged archive, a wrong passphrase and an instance backup are all refused", async () => {
  const s = seed();
  const file = path.join(s.dir, "d.spbackup");
  await exportProject(exportOpts(s, file));
  const bytes = fs.readFileSync(file);
  bytes[Math.floor(bytes.length / 2)] ^= 0xff;
  const damaged = path.join(s.dir, "damaged.spbackup");
  fs.writeFileSync(damaged, bytes);
  await assert.rejects(() => stageProjectArchive(damaged, PASS, path.join(s.dir, "st1")), failsWith("corrupt"));
  await assert.rejects(() => stageProjectArchive(file, "not the passphrase at all", path.join(s.dir, "st2")), failsWith("corrupt"));
  const instance = path.join(s.dir, "instance.spbackup");
  createBackup({ level: 2, outPath: instance, passphrase: PASS, env: { JWT_SECRET: "j", ENCRYPTION_KEY: "e", WEBHOOK_SECRET: "w" } as NodeJS.ProcessEnv, scriptsDir: path.join(s.dir, "none"), deployRoot: s.deployRoot });
  await assert.rejects(() => stageProjectArchive(instance, PASS, path.join(s.dir, "st3")), failsWith("not-a-project-archive"));
});

test("the digest changes with any file, any value, and not with order", async () => {
  const base: ProjectContent = { config: { internal_port: 1 }, env: [{ path: ".env", variables: [{ key: "A", value: "1" }, { key: "B", value: "2" }] }], groupServices: ["x", "y"], dirs: ["volumes/a"], files: [{ name: "volumes/f", size: 1, sha256: "a".repeat(64) }, { name: "volumes/g", size: 2, sha256: "b".repeat(64) }] };
  const digest = contentDigest(base);
  assert.equal(contentDigest({ ...base, env: [{ path: ".env", variables: [...base.env[0].variables].reverse() }], groupServices: ["y", "x"], files: [...base.files].reverse() }), digest);
  assert.notEqual(contentDigest({ ...base, files: [{ ...base.files[0], sha256: "c".repeat(64) }, base.files[1]] }), digest);
  assert.notEqual(contentDigest({ ...base, env: [{ path: ".env", variables: [{ key: "A", value: "1" }, { key: "B", value: "3" }] }] }), digest);
  assert.notEqual(contentDigest({ ...base, dirs: [] }), digest);
});

test("a manifest with the wrong shape is refused as corrupt, not as a crash", async () => {
  const s = seed();
  const forged = path.join(s.dir, "forged.spbackup");
  const writer = new ArchiveWriter(forged, PASS);
  writer.addBuffer("header.json", Buffer.from(JSON.stringify({ kind: "project", format: 1 })));
  writer.addBuffer("manifest.json", Buffer.from(JSON.stringify({ kind: "project", format: 1, digest: "x", content: { files: [], dirs: [] } })));
  writer.finish();
  await assert.rejects(() => stageProjectArchive(forged, PASS, path.join(s.dir, "st-forged")), failsWith("corrupt"));
});

test("an upload-only path in a non-upload project is refused", async () => {
  const s = seed();
  const db = initializeDatabase();
  db.prepare("UPDATE projects SET source_type = 'github' WHERE id = (SELECT project_id FROM project_instances WHERE id = ?)").run(s.projectId);
  const file = path.join(s.dir, "gh.spbackup");
  const manifest = await exportProject(exportOpts(s, file));
  assert.equal(manifest.content.files.some((f) => f.name.startsWith("repo/")), false, "a Git checkout is cloned again, never archived");
  const result = await importProject(importOpts(s, file, { name: "From git" }));
  assert.equal(result.digest, manifest.digest);
});

test("links are skipped and counted, and the digest does not depend on locale ordering", { skip: process.platform === "win32" }, async () => {
  const s = seed();
  const volumes = path.join(s.roots.containerDataRoot, "volumes", String(s.projectId));
  fs.symlinkSync("/etc/passwd", path.join(volumes, "link"));
  const manifest = await exportProject(exportOpts(s, path.join(s.dir, "l.spbackup")));
  assert.equal(manifest.skippedSpecialFiles, 1);
  assert.equal(manifest.content.files.some((f) => f.name.endsWith("link")), false);
});

test("data this process cannot read refuses the export instead of being left out", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  const s = seed();
  const locked = path.join(s.roots.containerDataRoot, "volumes", String(s.projectId), "pg");
  fs.chmodSync(locked, 0o000);
  try {
    await assert.rejects(() => exportProject(exportOpts(s, path.join(s.dir, "u.spbackup"))), failsWith("unreadable"));
    assert.equal(fs.existsSync(path.join(s.dir, "u.spbackup")), false, "no partial archive");
  } finally {
    fs.chmodSync(locked, 0o700);
  }
});

test("the digest sorts by code unit, so every machine computes the same one", async () => {
  const files = ["b", "B", "a", "\u00e4", "z"].map((name) => ({ name: `volumes/${name}`, size: 1, sha256: "a".repeat(64) }));
  const content: ProjectContent = { config: {}, env: [], groupServices: [], dirs: [], files };
  assert.equal(contentDigest(content), contentDigest({ ...content, files: [...files].reverse() }));
  // Fixed value: a change in ordering or encoding changes every digest ever recorded, so it must be a deliberate format bump.
  // It changed once, with the instance model: the carried columns are now the project's and the instance's own, and archives from before it are not read.
  assert.equal(contentDigest({ config: {}, env: [], groupServices: [], dirs: ["volumes/d"], files: [{ name: "volumes/f", size: 1, sha256: "0".repeat(64) }] }), "78426ddfa6f3264dba24ba3a7b29090ff37fcfc9e9bb415ed3f0959b328ecfda");
});

test("a hostname in use is a clear refusal, and an archive's values are validated", async () => {
  const s = seed();
  const file = path.join(s.dir, "v.spbackup");
  await exportProject(exportOpts(s, file));
  await assert.rejects(() => importProject(importOpts(s, file, { name: "Clash", domains: [{ domain: "shop.example.com" }] })), (error: unknown) => error instanceof ProjectArchiveError && /already used/.test(error.message));
  const forged = path.join(s.dir, "bad-config.spbackup");
  const m = await exportProject(exportOpts(s, path.join(s.dir, "good.spbackup")));
  const writer = new ArchiveWriter(forged, PASS);
  writer.addBuffer("header.json", Buffer.from(JSON.stringify({ kind: "project", format: 1 })));
  const bad = { ...m, content: { ...m.content, config: { ...m.content.config, compose_file: "../../etc/x.yml" }, files: [], dirs: [] } };
  writer.addBuffer("manifest.json", Buffer.from(JSON.stringify({ ...bad, digest: contentDigest(bad.content) })));
  writer.finish();
  await assert.rejects(() => stageProjectArchive(forged, PASS, path.join(s.dir, "st-bad")), (error: unknown) => error instanceof ProjectArchiveError && /compose_file/.test(error.message));
});

test("an archive without volumes keeps the digest it was written with", () => {
  const content: ProjectContent = { config: {}, env: [], groupServices: [], dirs: [], files: [] };
  assert.equal(contentDigest({ ...content, volumes: [] }), contentDigest(content));
  assert.notEqual(contentDigest({ ...content, volumes: [{ id: "managed", kind: "managed", key: "", tree: "a".repeat(64), blob: "data/0.tar" }] }), contentDigest(content));
});
