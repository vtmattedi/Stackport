import { before, test } from "node:test";
import assert from "node:assert/strict";
import { initializeDatabase } from "../src/config/database";
import { createProject, updateProject } from "./helpers/instances";
import { expectedComposeProjectName, projectFolderName, projectRepoDir } from "../src/modules/projects/workspace";

before(() => { initializeDatabase(); });

test("an instance's Compose name and folder are built from its ID and never change when anything is renamed", () => {
  const instance = createProject({ name: "drssa", sourceType: "upload" });
  assert.equal(expectedComposeProjectName(instance), `${instance.id}-drssa`);
  assert.equal(projectFolderName(instance), `${instance.id}-drssa`);
  const before = { compose: expectedComposeProjectName(instance), dir: projectRepoDir(instance) };

  const renamed = updateProject(instance.id, { name: "Divórcio Rápido" });
  assert.equal(renamed.projectName, "Divórcio Rápido");
  assert.equal(expectedComposeProjectName(renamed), before.compose);
  assert.equal(projectRepoDir(renamed), before.dir);

  const again = updateProject(instance.id, { name: "Third" });
  assert.equal(expectedComposeProjectName(again), before.compose);
  assert.equal(again.deployFolder, instance.deployFolder);
});

test("every lookup that finds an instance's stack, folder or network keeps working after a rename", async () => {
  const { containersOf } = await import("../src/modules/status/collect");
  const { classifyNetwork } = await import("../src/modules/maintenance/networks");
  const { projectDirs } = await import("../src/modules/backup/projectArchive");
  const { currentVolumeRoots } = await import("../src/modules/deployments/compose/managedVolumes");
  const instance = createProject({ name: "Shop", sourceType: "upload" });
  const renamed = updateProject(instance.id, { name: "Totally different" });
  const compose = `${instance.id}-shop`;

  const row = (name: string) => ({ composeProject: name, name: `${name}-web-1` }) as Parameters<typeof containersOf>[1][number];
  assert.equal(containersOf(renamed, [row(compose), row("other")]).length, 1, "the dashboard still sees the running containers");

  const stored = { id: instance.id, source_type: "upload", deploy_folder: instance.deployFolder };
  assert.equal(projectDirs(stored, currentVolumeRoots(), "/deploy").repo, `/deploy/${compose}`, "backups and moves read the folder the files are in");

  const net = classifyNetwork({ Name: `${compose}_default`, Labels: { "com.docker.compose.project": compose } } as never, [{ id: instance.id, name: renamed.name, compose_name: compose }]);
  assert.equal(net.projectId, instance.id, "the network still belongs to the instance");
});

test("the stored folder wins over the Compose name", () => {
  assert.equal(projectFolderName({ deployFolder: "legacy-dir" }), "legacy-dir");
  assert.equal(expectedComposeProjectName({ composeName: "7-shop" }), "7-shop");
});
