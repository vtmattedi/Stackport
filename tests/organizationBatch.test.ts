import assert from "node:assert/strict";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import { closeDatabase, initializeDatabase } from "../src/config/database";
import { createApiToken } from "../src/modules/identity/apiTokens";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { SESSION_COOKIE } from "../src/modules/identity/sessionCookie";
import { getInstance } from "../src/modules/projects/instances";
import { healthChecker } from "../src/modules/deployments/health";
import { createInstance } from "../src/modules/projects/instanceLifecycle";
import { createProject, updateProject } from "./helpers/instances";
import { getAuditEntries } from "../src/shared/auditStore";
import { addManagedDomain } from "../src/modules/ingress/managedDomains";
import type { InstanceContext } from "../src/modules/projects/types";

/** Organization batches target projects. The environment belongs to an instance, so it is not part of what is compared. */
const select = (instance: InstanceContext) => ({
  id: instance.projectId,
  expected: {
    groupName: instance.groupName,
    classification: instance.classification && (instance.classification.purpose || instance.classification.tags.length)
      ? { ...instance.classification, environment: null } : null,
  },
});

test("administrator organization batches are atomic, audited, conflict-aware and repeatable", async (t) => {
  initializeDatabase();
  addManagedDomain("example.test");
  const a = createProject({ name: "Alpha", groupName: "Team A", githubRepo: "sample/alpha", desiredBranch: "main",
    classification: { purpose: "Client", environment: "production", tags: ["Ops", "Keep"] } });
  const branch = createInstance(a.projectId, { branch: "preview", envMode: "shared_primary" });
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
    assert.equal((await post({ ...batch, targets: [select(a), select(getInstance(branch.id)!)] })).status, 400, "two instances of one project are one target twice");
    assert.equal((await post({ ...batch, changes: { tags: { add: Array.from({ length: 20 }, (_, i) => "tag-" + i) } } })).status, 400);
    assert.deepEqual(select(getInstance(a.id)!), select(a));
    updateProject(b.id, { classification: { ...b.classification!, purpose: "changed on another device" } });
    assert.equal((await post(batch)).status, 409);
    assert.deepEqual(select(getInstance(a.id)!), select(a));

    const current = { ...batch, targets: [select(a), select(getInstance(b.id)!)] };
    const applied = await post(current);
    assert.equal(applied.status, 200);
    assert.deepEqual(await applied.json(), { updated: [
      { id: a.projectId, fields: ["group", "purpose", "tags"] },
      { id: b.projectId, fields: ["group", "purpose", "tags"] },
    ], unchanged: [] });
    assert.deepEqual(getInstance(a.id)?.classification, { purpose: null, environment: "production", tags: ["Keep", "new"] });
    assert.equal(getInstance(branch.id)?.groupName, "Combined");
    assert.deepEqual(getInstance(branch.id)?.classification?.tags, getInstance(a.id)?.classification?.tags);
    assert.deepEqual(getInstance(b.id)?.classification, { purpose: null, environment: "test", tags: ["Beta only", "new"] });
    assert.deepEqual(await (await post(current)).json(), { updated: [], unchanged: [a.projectId, b.projectId] });
    const ungrouped = await post({ targets: [select(getInstance(a.id)!)], changes: { groupName: null } });
    assert.equal(ungrouped.status, 200);
    assert.equal(getInstance(a.id)?.groupName, null);
    assert.equal(getInstance(branch.id)?.groupName, null);
    assert.equal(getInstance(b.id)?.groupName, "Combined");
    assert.equal(health.mock.callCount(), 0);
    const audit = getAuditEntries().filter(({ action }) => action === "project.organization.bulk");
    assert.equal(audit.length, 2);
    assert.deepEqual(audit[0].meta, { projects: [{ id: a.projectId, fields: ["group"] }] });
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
    assert.ok(inventory.every(({ id }) => getInstance(id)?.classification?.purpose === "Regional portal"));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
  }
});
