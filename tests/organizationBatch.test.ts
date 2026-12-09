import assert from "node:assert/strict";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import { closeDatabase, initializeDatabase } from "../src/config/database";
import { createApiToken } from "../src/modules/identity/apiTokens";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { SESSION_COOKIE } from "../src/modules/identity/sessionCookie";
import { getProjectById } from "../src/modules/deployments/operations";
import { healthChecker } from "../src/modules/deployments/health";
import { createBranchDeployment } from "../src/modules/projects/branchDeployments";
import { createProject, updateProject } from "../src/modules/projects/operations";
import { getAuditEntries } from "../src/shared/auditStore";
import { addManagedDomain } from "../src/modules/ingress/managedDomains";
import type { Project } from "../src/modules/projects/types";

const select = (project: Project) => ({
  id: project.id,
  expected: { groupName: project.groupName, classification: project.classification ?? null },
});

test("administrator organization batches are atomic, audited, conflict-aware and repeatable", async (t) => {
  initializeDatabase();
  addManagedDomain("example.test");
  const a = createProject({ name: "Alpha", groupName: "Team A", githubRepo: "sample/alpha", autoDeployBranch: "main",
    classification: { purpose: "Client", environment: "production", tags: ["Ops", "Keep"] } });
  const branch = createBranchDeployment(a.id, { branch: "preview", env: "shared" });
  const b = createProject({ name: "Beta", groupName: "Team B", sourceType: "upload",
    classification: { purpose: "Personal", environment: "test", tags: ["Beta only"] } });
  const health = t.mock.method(healthChecker, "schedule", () => undefined);
  const { default: app } = await import("../src/app");
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/projects/organization/batch`;
  const admin = `${SESSION_COOKIE}=${encodeURIComponent(issueAuthToken("admin"))}`;
  const restricted = createApiToken({ name: "Fixture group", scope: "write", projectGroup: "Team A" });
  const post = (body: unknown, headers: Record<string, string> = { Cookie: admin }) => fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "stackport", ...headers }, body: JSON.stringify(body),
  });
  const original = [select(a), select(b)];
  const batch = {
    targets: original,
    changes: { groupName: "Combined", purpose: null, tags: { add: ["new", "ops"], remove: ["OPS"] } },
  };
  try {
    assert.equal((await post(batch, { Authorization: `Bearer ${restricted.token}` })).status, 401);
    assert.equal((await post(batch, {})).status, 401);
    assert.equal((await post({ ...batch, changes: { groupName: "x".repeat(101) } })).status, 400);
    assert.equal((await post({ ...batch, targets: [select(a), { ...select(b), id: 9001 }] })).status, 409);
    assert.equal((await post({ ...batch, targets: [select(a), select(branch)] })).status, 409);
    assert.equal((await post({ ...batch, changes: { tags: { add: Array.from({ length: 20 }, (_, i) => "tag-" + i) } } })).status, 400);
    assert.deepEqual(select(getProjectById(a.id)!), select(a));
    updateProject(b.id, { classification: { ...b.classification!, environment: "changed on another device" } });
    assert.equal((await post(batch)).status, 409);
    assert.deepEqual(select(getProjectById(a.id)!), select(a));

    const current = { ...batch, targets: [select(a), select(getProjectById(b.id)!)] };
    const applied = await post(current);
    assert.equal(applied.status, 200);
    assert.deepEqual(await applied.json(), { updated: [
      { id: a.id, fields: ["group", "purpose", "tags"] },
      { id: b.id, fields: ["group", "purpose", "tags"] },
    ], unchanged: [] });
    assert.deepEqual(getProjectById(a.id)?.classification, { purpose: null, environment: "production", tags: ["Keep", "new"] });
    assert.equal(getProjectById(branch.id)?.groupName, "Combined");
    assert.deepEqual(getProjectById(branch.id)?.classification, getProjectById(a.id)?.classification);
    assert.deepEqual(getProjectById(b.id)?.classification, { purpose: null, environment: "changed on another device", tags: ["Beta only", "new"] });
    assert.deepEqual(await (await post(current)).json(), { updated: [], unchanged: [a.id, b.id] });
    const ungrouped = await post({ targets: [select(getProjectById(a.id)!)], changes: { groupName: null } });
    assert.equal(ungrouped.status, 200);
    assert.equal(getProjectById(a.id)?.groupName, null);
    assert.equal(getProjectById(branch.id)?.groupName, null);
    assert.equal(getProjectById(b.id)?.groupName, "Combined");
    assert.equal(health.mock.callCount(), 0);
    const audit = getAuditEntries().filter(({ action }) => action === "project.organization.bulk");
    assert.equal(audit.length, 2);
    assert.deepEqual(audit[0].meta, { projects: [{ id: a.id, fields: ["group"] }] });
    assert.equal(audit[1].actor, "admin");

    const inventory = Array.from({ length: 100 }, (_, index) => createProject({
      name: "Workload " + (index + 1), sourceType: "upload", groupName: "Operations",
      classification: { purpose: "Customer portal", environment: "production", tags: ["customer-facing", "production-api", "shared-infrastructure"] },
    }));
    const largeBatch = { targets: inventory.map(select), changes: { purpose: "Regional portal" } };
    const body = JSON.stringify(largeBatch);
    assert.ok(Buffer.byteLength(body) > 10 * 1024);
    const rejected = await fetch(url.replace(/\/organization\/batch$/, ""), {
      method: "POST", headers: { Cookie: admin, "Content-Type": "application/json", "X-Requested-With": "stackport" }, body,
    });
    assert.equal(rejected.status, 413);
    const largeResult = await post(largeBatch);
    assert.equal(largeResult.status, 200);
    assert.equal((await largeResult.json() as { updated: unknown[] }).updated.length, inventory.length);
    assert.ok(inventory.every(({ id }) => getProjectById(id)?.classification?.purpose === "Regional portal"));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
  }
});
