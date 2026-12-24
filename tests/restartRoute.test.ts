import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { initializeDatabase } from "../src/config/database";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { createProject } from "./helpers/instances";
import { actionRegistry, projectRepoKey } from "../src/modules/actions/registry";
import app from "../src/app";

let server: Server;
let base: string;
let token: string;

before(async () => {
  initializeDatabase();
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  token = issueAuthToken("admin");
});
after(() => { server.close(); });

const restart = (id: number, auth = true): Promise<Response> =>
  fetch(`${base}/api/instances/${id}/restart`, { method: "POST", headers: auth ? { Authorization: `Bearer ${token}` } : {} });

test("a restart needs a login and an existing project", async () => {
  const { id } = createProject({ name: "restart-a", sourceType: "upload" });
  assert.equal((await restart(id, false)).status, 401);
  assert.equal((await restart(999999)).status, 404);
});

test("a restart is refused while something else runs for the project", async () => {
  const { id } = createProject({ name: "restart-b", sourceType: "upload" });
  let release!: () => void;
  actionRegistry.tryStart(projectRepoKey(id), "deploy", { projectId: id }, () => new Promise((resolve) => { release = () => resolve({ ok: true, output: "" }); }));
  assert.equal((await restart(id)).status, 409);
  release();
});

test("a restart runs as an action of its own kind", async () => {
  const { id } = createProject({ name: "restart-c", sourceType: "upload" });
  const res = await restart(id);
  assert.equal(res.ok, true);
  assert.equal(actionRegistry.get(projectRepoKey(id))?.kind, "restart");
});
