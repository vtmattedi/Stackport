import assert from "node:assert/strict";
import { test } from "node:test";
import { busiestSeries } from "../client/src/lib/busiestSeries";
import { classificationDraft, organizationPatch } from "../client/src/lib/projectClassification";
import { projectStatus, type ProjectStatusKind } from "../client/src/lib/projectStatus";
import { githubErrorMessage } from "../src/modules/automation/githubPolling";

test("a project shows its primary instance's status, whatever its previews are doing", () => {
  const instances = [{ id: 2, isPrimary: false }, { id: 1, isPrimary: true }];
  const status = (states: Record<number, ProjectStatusKind>) => projectStatus(instances, (id) => states[id]);
  assert.equal(status({ 1: "ready", 2: "not-deployed" }), "ready");
  assert.equal(status({ 1: "down", 2: "ready" }), "down");
  assert.equal(status({ 2: "ready" }), "unknown");
  assert.equal(projectStatus([], () => "ready"), "unknown");
});

test("an untouched organization form has nothing to save, even when the server leaves out the environment", () => {
  const classification = { purpose: "Client", tags: ["shop"] } as unknown as { purpose: string; environment: null; tags: string[] };
  const project = { groupName: "Client A", classification };
  const draft = classificationDraft(classification);
  assert.deepEqual(organizationPatch(project, "Client A", draft), {});
  assert.deepEqual(organizationPatch(project, "Client A", { ...draft, tags: "shop, new" }).classification?.tags, ["shop", "new"]);
  assert.equal(organizationPatch(project, "Client A", { purpose: "", environment: "", tags: "" }).classification, null);
});

test("the usage chart keeps the busiest series and ignores missing samples", () => {
  const series = [{ id: "low", values: [1, 1] }, { id: "none", values: [null, null] }, { id: "gap", values: [null, 9] }, { id: "mid", values: [4, 6] }];
  assert.deepEqual(busiestSeries(series, 2).map(({ id }) => id), ["gap", "mid"]);
});

test("GitHub errors never repeat the raw response", () => {
  const context = { authenticated: true, rateLimited: false, resetsAt: null };
  const body = '{"message":"Not Found","documentation_url":"https://docs.github.com"}';
  for (const status of [401, 403, 404, 500]) assert.doesNotMatch(githubErrorMessage(status, body, context), /[{}]|documentation_url/);
  assert.match(githubErrorMessage(404, body, { ...context, authenticated: false }), /needs a GitHub token/);
  assert.match(githubErrorMessage(403, '{"message":"Resource not accessible"}', context), /Resource not accessible/);
  assert.equal(githubErrorMessage(502, "<html>Bad gateway</html>", context), "GitHub returned an error (502).");
  assert.match(githubErrorMessage(403, body, { ...context, rateLimited: true, resetsAt: "2026-12-24T10:00:00.000Z" }), /resets at 2026-12-24T10/);
});
