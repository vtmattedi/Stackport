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
