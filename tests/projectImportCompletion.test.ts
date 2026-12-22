import assert from "node:assert/strict";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import app from "../src/app";
import { closeDatabase, initializeDatabase } from "../src/config/database";
import { recordFailedDeployment, recordSuccessfulDeployment } from "../src/modules/deployments/history";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { listProjectDomains } from "../src/modules/ingress/domains";
import { addManagedDomain } from "../src/modules/ingress/managedDomains";

test("imports keep automation and automatic hostnames off until a successful deployment and finish idempotently", async () => {
  initializeDatabase();
  addManagedDomain("example.com", true);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const headers = { Authorization: `Bearer ${issueAuthToken("admin")}`, "Content-Type": "application/json" };
  const request = (route: string, method = "POST", body?: unknown) => fetch(root + route, { method, headers, body: JSON.stringify(body) });
  const deployment = { branch: "main", commitSha: null, composeFileName: "compose.yml", triggeredBy: "manual", sourceCompose: null, effectiveCompose: null };
  try {
    for (const explicit of [false, true]) {
      const name = explicit ? "chosen" : "automatic";
      const created = await request("/projects", "POST", { name, githubRepo: "owner/repo", deferDefaultHostname: true, ...(explicit ? { domain: "explicit.example.com" } : {}) });
      assert.equal(created.status, 201);
      const view = await created.json() as { instances: { id: number; deployTrigger: string; isPrimary: boolean }[] };
      const project = view.instances.find((item) => item.isPrimary)!;
      const route = `/instances/${project.id}/import/finish`;
      assert.equal(project.deployTrigger, "manual");
      assert.deepEqual(listProjectDomains(project.id).map(item => item.domain), explicit ? ["explicit.example.com"] : []);

      recordFailedDeployment(project.id, deployment, "invalid Compose");
      assert.equal((await request(route)).status, 409);
      assert.equal((await request(`/instances/${project.id}/deploy-trigger`, "PUT", { trigger: "poller" })).status, 409);
      assert.equal((await request(`/instances/${project.id}/webhook/reinstall`)).status, 400);
      assert.deepEqual(listProjectDomains(project.id).map(item => item.domain), explicit ? ["explicit.example.com"] : []);

      recordSuccessfulDeployment(project.id, deployment);
      const attempts = await Promise.all([request(route), request(route)]);
      assert.deepEqual(attempts.map(item => item.status), [200, 200]);
      assert.deepEqual(listProjectDomains(project.id).map(item => item.domain), [explicit ? "explicit.example.com" : "automatic.example.com"]);
      assert.equal((await request(`/instances/${project.id}/deploy-trigger`, "PUT", { trigger: "poller" })).status, 200);
    }
  } finally {
    await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
    closeDatabase();
  }
});
