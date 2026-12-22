import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import app from "../src/app";
import { getDatabase, initializeDatabase } from "../src/config/database";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { createProject } from "./helpers/instances";
import { encryptSecret } from "../src/shared/crypto";

test("vault inventory reports recorded links without secrets and guards linked provider credentials", async (context) => {
  initializeDatabase();
  const db = getDatabase();
  const secret = "fixture-private-credential";
  const insert = db.prepare("INSERT INTO credentials (type, alias, secret_enc) VALUES (?, ?, ?)");
  const github = Number(insert.run("github", "fixture-source", encryptSecret(secret)).lastInsertRowid);
  const hostinger = Number(insert.run("hostinger", "fixture-host", encryptSecret(secret)).lastInsertRowid);
  const storage = Number(insert.run("backblaze_b2", "fixture-storage", encryptSecret(secret)).lastInsertRowid);
  const project = createProject({ name: "Inventory fixture", sourceType: "github", githubRepo: "fixture/project" });
  const implicit = createProject({ name: "Default token fixture", sourceType: "github", githubRepo: "fixture/default-token" });
  const appProject = createProject({ name: "App fixture", sourceType: "github", githubRepo: "fixture/app" });
  createProject({ name: "Upload fixture", sourceType: "upload" });
  db.prepare("UPDATE projects SET credential_id = ?, github_credential_id = ? WHERE id = (SELECT project_id FROM project_instances WHERE id = ?)").run(github, github, project.id);
  db.prepare("UPDATE projects SET github_auth_mode = 'app' WHERE id = (SELECT project_id FROM project_instances WHERE id = ?)").run(appProject.id);
  db.prepare("UPDATE credentials SET is_default = 1, username = 'fixture-account' WHERE id = ?").run(github);
  db.prepare("INSERT OR REPLACE INTO hostinger_settings (id, credential_id) VALUES (1, ?)").run(hostinger);
  db.prepare("UPDATE scheduled_backup_settings SET b2_credential_id = ? WHERE id = 1").run(storage);

  const server = app.listen(0, "127.0.0.1");
  context.after(() => { server.close(); });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/credentials`;
  const headers = { authorization: `Bearer ${issueAuthToken("admin")}` };
  assert.equal((await fetch(`${url}?include=usage`)).status, 401);
  const inventory = await fetch(`${url}?include=usage`, { headers });
  assert.equal(inventory.status, 200);
  const text = await inventory.text();
  assert.doesNotMatch(text, /fixture-private-credential|secret_enc/);
  const saved = JSON.parse(text) as { id: number; uses: { kind: string; name: string; projectId: number | null }[] }[];
  assert.deepEqual(saved.find(({ id }) => id === github)?.uses, [
    { kind: "project", name: implicit.name, projectId: implicit.id },
    { kind: "project", name: project.name, projectId: project.id },
  ]);
  assert.deepEqual(saved.find(({ id }) => id === hostinger)?.uses.map(({ kind }) => kind), ["hostinger"]);
  assert.deepEqual(saved.find(({ id }) => id === storage)?.uses.map(({ kind }) => kind), ["backup"]);
  for (const id of [hostinger, storage]) assert.equal((await fetch(`${url}/${id}`, { method: "DELETE", headers })).status, 409);
  assert.doesNotMatch(await (await fetch(url, { headers })).text(), /"uses"/);
});
