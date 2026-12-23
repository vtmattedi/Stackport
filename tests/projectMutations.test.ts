import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "net";
import type { Server } from "http";
import app from "../src/app";
import { initializeDatabase, getDatabase } from "../src/config/database";
import { requireInstance, updateInstance } from "../src/modules/projects/operations";
import { createProject, updateProject } from "./helpers/instances";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { encryptSecret } from "../src/shared/crypto";

let server: Server; let base: string; let token: string;
before(async () => {
  initializeDatabase(); token = issueAuthToken("admin"); server = app.listen(0);
  await new Promise<void>(resolve => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
after(() => { server.close(); });
const project = () => createProject({ name: "mutation-fixture", sourceType: "github", githubRepo: "owner/repo" });
const PROJECT_FIELDS = new Set(["name", "groupName", "classification", "githubRepo", "credentialId", "githubCredentialId", "composePolicyEnforced", "hardenedDefaults"]);
/** Project fields go to the project, the rest to the instance: the two PATCH routes that replaced the old single one. */
async function patch(id: number, data: Record<string, unknown>): Promise<Response> {
  const send = (route: string, body: object) => fetch(`${base}${route}`, { method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const entries = Object.entries(data);
  const projectPart = Object.fromEntries(entries.filter(([key]) => PROJECT_FIELDS.has(key)));
  const instancePart = Object.fromEntries(entries.filter(([key]) => !PROJECT_FIELDS.has(key)));
  let last: Response | null = null;
  if (Object.keys(projectPart).length > 0 || Object.keys(instancePart).length === 0) {
    last = await send(`/projects/${requireInstance(id).projectId}`, projectPart);
    if (!last.ok) return last;
  }
  if (Object.keys(instancePart).length > 0) last = await send(`/instances/${id}`, instancePart);
  return last!;
}

test("HTTP update preserves legacy name and interval normalization while direct operations stay strict", async () => {
  const source = project();
  assert.equal((await patch(source.id, { name: "" })).status, 400, "the project route is strict: an empty name is refused");
  assert.equal((await patch(source.id, { healthCheckIntervalS: "37" })).status, 200, "the instance route keeps the old interval normalization");
  assert.equal(requireInstance(source.id).name, "mutation-fixture");
  assert.equal(requireInstance(source.id).healthCheckIntervalS, 0);
  assert.throws(() => updateProject(source.id, { name: "" }));
  updateProject(source.id, { healthCheckIntervalS: "37" });
  assert.equal(requireInstance(source.id).healthCheckIntervalS, 37);
});

test("HTTP credential normalization preserves legacy numeric-prefix inputs without weakening direct operations", async () => {
  const source = project();
  const id = Number(getDatabase().prepare("INSERT INTO credentials (type,alias,secret_enc) VALUES ('api_key','mutation-key',?)").run(encryptSecret("test-key")).lastInsertRowid);
  assert.equal((await patch(source.id, { credentialId: `${id}-legacy` })).status, 400, "the project route does not accept a numeric prefix");
  assert.equal((await patch(source.id, { credentialId: id })).status, 200);
  assert.equal(requireInstance(source.id).credentialId, id);
  assert.throws(() => updateProject(source.id, { credentialId: `${id}-legacy` }));
  assert.equal((await patch(source.id, { credentialId: "" })).status, 200, "an empty value clears the credential");
  assert.equal(requireInstance(source.id).credentialId, null);
});

test("HTTP and direct updates retain their distinct empty branch and nginx validation contracts", async () => {
  const source = project();
  assert.equal((await patch(source.id, { desiredBranch: "   " })).status, 200);
  assert.equal(requireInstance(source.id).desiredBranch, "");
  updateProject(source.id, { desiredBranch: "   " });
  assert.equal(requireInstance(source.id).desiredBranch, null);
  assert.equal((await patch(source.id, { nginxExtraConfig: "  " })).status, 400);
  updateProject(source.id, { nginxExtraConfig: "  " });
  assert.equal(requireInstance(source.id).nginxExtraConfig, null);
});

test("HTTP invalid branch types keep the existing selection and object ports stay rejected", async () => {
  const source = project();
  updateProject(source.id, { desiredBranch: "release" });
  assert.equal((await patch(source.id, { desiredBranch: 42 })).status, 200);
  assert.equal(requireInstance(source.id).desiredBranch, "release");
  assert.equal((await patch(source.id, { internalPort: [8080] })).status, 400);
  assert.equal(requireInstance(source.id).internalPort, null);
});

test("extra nginx directives re-apply nginx for a project routed through a domain, with no legacy port", () => {
  const source = project();
  const db = getDatabase();
  assert.equal(updateInstance(source.id, { nginxExtraConfig: "client_max_body_size 1m;" }).nginxFieldsChanged, false, "an unrouted project has nothing to rewrite");
  db.prepare("INSERT INTO project_domains (instance_id, domain, service, container_port) VALUES (?, 'routed-extra.example.test', 'web', 80)").run(source.id);
  assert.equal(requireInstance(source.id).internalPort, null);
  const changed = updateInstance(source.id, { nginxExtraConfig: "client_max_body_size 130m;" });
  assert.equal(changed.nginxFieldsChanged, true);
  assert.equal(updateInstance(source.id, { nginxExtraConfig: "client_max_body_size 130m;" }).nginxFieldsChanged, false, "an unchanged value needs no apply");
  assert.equal(updateInstance(source.id, { nginxExtraBlocks: "location /x { return 204; }" }).nginxFieldsChanged, true);
});
