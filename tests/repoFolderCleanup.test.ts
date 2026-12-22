import { legacyProjectInsert } from "./helpers/instances";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { closeDatabase, getDatabase, initializeDatabase } from "../src/config/database";
import { cleanOrphanFolder, deployRoot, scanProjectRepoFolders } from "../src/modules/deployments/operations";

before(() => { initializeDatabase(); });
after(() => closeDatabase());

async function createFolder(name: string, files: string[] = []) {
  const folder = path.join(deployRoot(), name);
  await fs.mkdir(folder, { recursive: true });
  for (const file of files) await fs.writeFile(path.join(folder, file), "");
  return folder;
}

test("the scan and cleanup protect custom Compose files and deployed snapshots", async () => {
  const names = ["101-custom", "102-snapshot"];
  const folders = await Promise.all([
    createFolder(names[0], ["deploy.prod.yaml"]),
    createFolder(names[1], [".stackport-deployed-compose.snapshot"]),
  ]);

  const scan = await scanProjectRepoFolders();
  assert.deepEqual(scan.orphanFolders.filter((folder) => names.includes(folder.folder)).map((folder) => folder.hasCompose), [true, true]);
  for (const folder of folders) {
    assert.equal((await cleanOrphanFolder(folder)).ok, false);
    assert.ok((await fs.stat(folder)).isDirectory());
  }
});

test("cleanup is limited to unregistered directories listed by the scan", async () => {
  const project = legacyProjectInsert(getDatabase(), "INSERT INTO projects (name, source_type) VALUES ('Active', 'github')").run();
  const active = await createFolder(`${project.lastInsertRowid}-old-name`);
  assert.equal((await cleanOrphanFolder(active)).ok, false);

  const orphan = await createFolder("103-empty");
  const nested = await createFolder("103-empty/nested");
  await assert.rejects(cleanOrphanFolder(nested), /directly inside/);
  assert.equal((await cleanOrphanFolder(orphan)).ok, true);
  await assert.rejects(fs.stat(orphan), { code: "ENOENT" });
});
