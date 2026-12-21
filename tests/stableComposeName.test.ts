import { before, test } from "node:test";
import assert from "node:assert/strict";
import { getDatabase, initializeDatabase } from "../src/config/database";
import { createProject, updateProject } from "../src/modules/projects/operations";
import { expectedComposeProjectName, projectRepoDir } from "../src/modules/projects/workspace";
import migration from "../src/migrations/044_project_compose_slug";

before(() => { initializeDatabase(); });

test("renaming a project keeps its Compose project name, deploy folder and so its volumes", () => {
  const project = createProject({ name: "drssa", sourceType: "upload" });
  const before = { compose: expectedComposeProjectName(project), dir: projectRepoDir(project) };
  assert.equal(before.compose, `${project.id}-drssa`);
  const renamed = updateProject(project.id, { name: "Divórcio Rápido" }).project;
  assert.equal(renamed.name, "Divórcio Rápido");
  assert.equal(expectedComposeProjectName(renamed), before.compose);
  assert.equal(projectRepoDir(renamed), before.dir);
  assert.equal(expectedComposeProjectName(updateProject(project.id, { name: "Third" }).project), before.compose);
});

test("a project stored without a slug keeps the name it had when it is first renamed", () => {
  const project = createProject({ name: "Legacy Shop", sourceType: "upload" });
  getDatabase().prepare("UPDATE projects SET compose_slug = NULL WHERE id = ?").run(project.id);
  const renamed = updateProject(project.id, { name: "Something else" }).project;
  assert.equal(expectedComposeProjectName(renamed), `${project.id}-legacy-shop`);
});

test("the migration keeps the slug of a project's current name, or the one its folder still carries after an earlier rename", () => {
  const db = getDatabase();
  const plain = createProject({ name: "Plain", sourceType: "upload" });
  const renamedBefore = createProject({ name: "Old name", sourceType: "upload" });
  db.prepare("UPDATE projects SET compose_slug = NULL, name = 'New name' WHERE id = ?").run(renamedBefore.id);
  db.prepare("UPDATE projects SET compose_slug = NULL WHERE id = ?").run(plain.id);
  const fs = require("fs") as typeof import("fs");
  const path = require("path") as typeof import("path");
  const root = path.resolve(require("../src/config/env").config.deployRoot as string);
  fs.mkdirSync(path.join(root, `${renamedBefore.id}-old-name`), { recursive: true });
  try {
    migration.up(db);
    const slug = (id: number) => (db.prepare("SELECT compose_slug AS s FROM projects WHERE id = ?").get(id) as { s: string }).s;
    assert.equal(slug(plain.id), "plain");
    assert.equal(slug(renamedBefore.id), "old-name", "the folder the containers were created from wins over the new display name");
  } finally { fs.rmSync(path.join(root, `${renamedBefore.id}-old-name`), { recursive: true, force: true }); }
});

test("every lookup that finds a project's stack, folder or network keeps working after a rename", async () => {
  const { containersOf } = await import("../src/modules/status/collect");
  const { classifyNetwork } = await import("../src/modules/maintenance/networks");
  const { projectDirs } = await import("../src/modules/backup/projectArchive");
  const { currentVolumeRoots } = await import("../src/modules/deployments/compose/managedVolumes");
  const project = createProject({ name: "Shop", sourceType: "upload" });
  const renamed = updateProject(project.id, { name: "Totally different" }).project;
  const compose = `${project.id}-shop`;

  const row = (name: string) => ({ composeProject: name, name: `${name}-web-1` }) as Parameters<typeof containersOf>[1][number];
  assert.equal(containersOf(renamed, [row(compose), row("other")]).length, 1, "the dashboard still sees the running containers");

  const stored = getDatabase().prepare("SELECT id, name, compose_slug, deploy_folder, source_type FROM projects WHERE id = ?").get(project.id) as { id: number; name: string; compose_slug: string | null; deploy_folder: string | null; source_type: string };
  assert.equal(projectDirs(stored, currentVolumeRoots(), "/deploy").repo, `/deploy/${compose}`, "backups and moves read the folder the files are in");

  const net = classifyNetwork({ Name: `${compose}_default`, Labels: { "com.docker.compose.project": compose } } as never, [stored]);
  assert.equal(net.projectId, project.id, "the network still belongs to the project");
});

test("the deploy folder is stored with the project and does not move when it is renamed", async () => {
  const { projectFolderName } = await import("../src/modules/projects/workspace");
  const project = createProject({ name: "Folder Test", sourceType: "upload" });
  assert.equal(project.deployFolder, `${project.id}-folder-test`);
  const renamed = updateProject(project.id, { name: "Anything else" }).project;
  assert.equal(renamed.deployFolder, project.deployFolder);
  assert.equal(projectRepoDir(renamed), projectRepoDir(project));

  // A row stored without a folder falls back to its Compose name, and is given one the first time it is renamed.
  getDatabase().prepare("UPDATE projects SET deploy_folder = NULL WHERE id = ?").run(project.id);
  const legacy = getDatabase().prepare("SELECT id, name, compose_slug, deploy_folder FROM projects WHERE id = ?").get(project.id) as { id: number; name: string; compose_slug: string | null; deploy_folder: string | null };
  assert.equal(projectFolderName(legacy), `${project.id}-folder-test`);
  const again = updateProject(project.id, { name: "Third" }).project;
  assert.equal(again.deployFolder, `${project.id}-folder-test`);
});

test("the folder is independent of the Compose name: the stored folder wins", async () => {
  const { projectFolderName } = await import("../src/modules/projects/workspace");
  assert.equal(projectFolderName({ id: 7, name: "x", composeSlug: "shop", deployFolder: "legacy-dir" }), "legacy-dir");
  assert.equal(expectedComposeProjectName({ id: 7, name: "x", composeSlug: "shop" }), "7-shop");
});

test("migration 045 gives existing projects the folder they already had", async () => {
  const migration45 = (await import("../src/migrations/045_project_deploy_folder")).default;
  const project = createProject({ name: "Backfill", sourceType: "upload" });
  getDatabase().prepare("UPDATE projects SET deploy_folder = NULL WHERE id = ?").run(project.id);
  migration45.up(getDatabase());
  const row = getDatabase().prepare("SELECT deploy_folder AS f FROM projects WHERE id = ?").get(project.id) as { f: string };
  assert.equal(row.f, `${project.id}-backfill`);
});
