import { test } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ApiToken } from "../src/modules/identity/apiTokens";
import { ConfirmationStore } from "../src/transports/mcp/writeTools";
import { plannedOrganization, registerOrganizationTools, type OrganizationChange, type OrganizationDeps } from "../src/transports/mcp/organizationTools";
import { ProjectAdminError } from "../src/modules/projects/operations";

const token = (overrides: Partial<ApiToken> = {}): ApiToken => ({
  id: 7, name: "ci", prefix: "spk_abc", scopes: ["read", "write"], projectGroup: null, oauthClientId: null, createdAt: "", lastUsedAt: null, expiresAt: null, revokedAt: null, ...overrides,
});

type State = { name: string; group: string | null; purpose: string | null; environment: string | null; tags: string[]; inheritsFrom: number | null };
const initial = (): Record<number, State> => ({
  1: { name: "shop", group: "prod", purpose: "api", environment: "production", tags: ["Billing"], inheritsFrom: null },
  2: { name: "blog", group: "staging", purpose: null, environment: null, tags: [], inheritsFrom: null },
  3: { name: "shop-feature", group: "prod", purpose: null, environment: null, tags: [], inheritsFrom: 1 },
});

async function connect(options: { token?: ApiToken } = {}) {
  const state = initial();
  const renamed: { projectId: number; name: string }[] = [];
  const applied: { projectId: number; change: OrganizationChange }[] = [];
  const deps: OrganizationDeps = {
    current: (id) => (state[id] ? { ...state[id] } : null),
    rename: (id, name) => { if (name === "taken") throw new ProjectAdminError(409, "That name is in use."); state[id].name = name; renamed.push({ projectId: id, name }); },
    apply: (projectId, change) => {
      if (change.purpose === "boom") throw new ProjectAdminError(409, "Organization changed after selection.");
      applied.push({ projectId, change });
      return { fields: ["group"], groupChanged: change.group !== undefined };
    },
  };
  const server = new McpServer({ name: "test", version: "1" });
  registerOrganizationTools(server, options.token ?? token(), deps, new ConfirmationStore());
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "c", version: "1" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const rename = async (args: Record<string, unknown>) => {
    const result = await client.callTool({ name: "stackport_rename_project", arguments: args });
    return { isError: result.isError === true, text: (result.content as { text: string }[])[0]?.text ?? "", body: result.structuredContent as Record<string, unknown> | undefined };
  };
  const call = async (args: Record<string, unknown>) => {
    const result = await client.callTool({ name: "stackport_set_project_organization", arguments: args });
    return { isError: result.isError === true, text: (result.content as { text: string }[])[0]?.text ?? "", body: result.structuredContent as Record<string, unknown> | undefined };
  };
  return { call, rename, renamed, applied, close: () => client.close() };
}

test("the first call previews and changes nothing; the confirmed call applies exactly what was shown", async () => {
  const h = await connect();
  const args = { projectId: 1, environment: "staging", addTags: ["eu"], removeTags: ["billing"] };
  const preview = await h.call(args);
  assert.equal(preview.body?.requiresConfirmation, true);
  assert.deepEqual(h.applied, []);
  const done = await h.call({ ...args, confirmationId: preview.body?.confirmationId });
  assert.equal(done.body?.done, true);
  assert.deepEqual(h.applied, [{ projectId: 1, change: { environment: "staging", addTags: ["eu"], removeTags: ["billing"] } }]);
  await h.close();
});

test("a confirmation is single use and bound to its arguments", async () => {
  const h = await connect();
  const preview = await h.call({ projectId: 1, addTags: ["eu"] });
  const other = await h.call({ projectId: 1, addTags: ["us"], confirmationId: preview.body?.confirmationId });
  assert.equal(other.isError, true);
  const again = await h.call({ projectId: 1, addTags: ["eu"], confirmationId: preview.body?.confirmationId });
  assert.equal(again.isError, true, "the id was spent by the mismatched call");
  assert.deepEqual(h.applied, []);
  await h.close();
});

test("a request that changes nothing is reported without a confirmation", async () => {
  const h = await connect();
  const res = await h.call({ projectId: 1, group: "prod", addTags: ["billing"] });
  assert.equal(res.body?.unchanged, true);
  await h.close();
});

test("a token limited to a group cannot move projects between groups or touch other groups", async () => {
  const h = await connect({ token: token({ projectGroup: "prod" }) });
  assert.match((await h.call({ projectId: 1, group: "staging" })).text, /cannot move projects/);
  assert.match((await h.call({ projectId: 2, addTags: ["x"] })).text, /may only act on projects in the group "prod"/);
  assert.equal((await h.call({ projectId: 1, addTags: ["x"] })).body?.requiresConfirmation, true, "labels inside its own group are fine");
  await h.close();
});

test("a branch deployment points to its primary project, and unknown projects and bad names are refused", async () => {
  const h = await connect();
  assert.match((await h.call({ projectId: 3, addTags: ["x"] })).text, /inherits its organization from project 1/);
  assert.match((await h.call({ projectId: 99, addTags: ["x"] })).text, /No project with id 99/);
  assert.equal((await h.call({ projectId: 1, addTags: ["a,b"] })).isError, true);
  assert.match((await h.call({ projectId: 1, addTags: Array.from({ length: 20 }, (_, i) => `t${i}`) })).text, /more than 20 tags/);
  await h.close();
});

test("a rejected apply is reported as a tool error", async () => {
  const h = await connect();
  const preview = await h.call({ projectId: 1, purpose: "boom" });
  const res = await h.call({ projectId: 1, purpose: "boom", confirmationId: preview.body?.confirmationId });
  assert.equal(res.isError, true);
  assert.match(res.text, /changed after selection/);
  await h.close();
});

test("plannedOrganization matches tags without regard to case and lets removal win", () => {
  const now = { name: "x", group: null, purpose: null, environment: null, tags: ["Billing", "eu"], inheritsFrom: null };
  assert.deepEqual(plannedOrganization(now, { addTags: ["BILLING", "api"], removeTags: ["EU", "api"] }).tags, ["Billing"]);
  assert.equal(plannedOrganization(now, { group: null }).group, null);
  assert.equal(plannedOrganization({ ...now, group: "prod" }, {}).group, "prod");
});

test("rename: preview first, then the confirmed call renames to exactly the name shown", async () => {
  const h = await connect();
  const preview = await h.rename({ projectId: 1, name: "  store  " });
  assert.equal(preview.body?.requiresConfirmation, true);
  assert.match(String(preview.body?.summary), /Rename "shop" to "store"/);
  assert.deepEqual(h.renamed, []);
  assert.equal((await h.rename({ projectId: 1, name: "other", confirmationId: preview.body?.confirmationId })).isError, true, "bound to the name it described");
  const again = await h.rename({ projectId: 1, name: "store" });
  const done = await h.rename({ projectId: 1, name: "store", confirmationId: again.body?.confirmationId });
  assert.deepEqual(done.body, { done: true, projectId: 1, name: "store", previousName: "shop" });
  assert.deepEqual(h.renamed, [{ projectId: 1, name: "store" }]);
  await h.close();
});

test("rename: same name, blank name, unknown project, other group and a rejected name", async () => {
  const h = await connect({ token: token({ projectGroup: "prod" }) });
  assert.equal((await h.rename({ projectId: 1, name: "shop" })).body?.unchanged, true);
  assert.match((await h.rename({ projectId: 1, name: "   " })).text, /cannot be empty/);
  assert.match((await h.rename({ projectId: 99, name: "x" })).text, /No project with id 99/);
  assert.match((await h.rename({ projectId: 2, name: "x" })).text, /may only act on projects in the group "prod"/);
  const preview = await h.rename({ projectId: 1, name: "taken" });
  const res = await h.rename({ projectId: 1, name: "taken", confirmationId: preview.body?.confirmationId });
  assert.match(res.text, /in use/);
  await h.close();
});
