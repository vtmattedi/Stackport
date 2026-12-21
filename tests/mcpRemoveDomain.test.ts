import { before, test } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { initializeDatabase } from "../src/config/database";
import type { ApiToken } from "../src/modules/identity/apiTokens";
import { createProject } from "../src/modules/projects/operations";
import { addProjectDomain, listProjectDomains } from "../src/modules/ingress/domains";
import { registerSetupWriteTools } from "../src/transports/mcp/setupTools";

before(() => { initializeDatabase(); });

const token = (overrides: Partial<ApiToken> = {}): ApiToken => ({
  id: 11, name: "ci", prefix: "spk_abc", scopes: ["read", "write"], projectGroup: null, oauthClientId: null, createdAt: "", lastUsedAt: null, expiresAt: null, revokedAt: null, ...overrides,
});

async function connect(t: ApiToken = token()) {
  const server = new McpServer({ name: "t", version: "1" });
  registerSetupWriteTools(server, t);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "c", version: "1" });
  await Promise.all([server.connect(b), client.connect(a)]);
  const call = async (args: Record<string, unknown>) => {
    const result = await client.callTool({ name: "stackport_remove_project_domain", arguments: args });
    return { isError: result.isError === true, text: (result.content as { text: string }[])[0]?.text ?? "", body: result.structuredContent as Record<string, unknown> | undefined };
  };
  return { call, close: () => client.close(), client };
}

test("removing a URL needs the exact hostname and a confirmation; nothing changes before the second call", async () => {
  const project = createProject({ name: "rm-1", sourceType: "upload", groupName: "rm-group" });
  const keep = addProjectDomain(project.id, "keep.rm-test.example.com", false);
  const drop = addProjectDomain(project.id, "drop.rm-test.example.com", false);
  const h = await connect();
  const tool = (await h.client.listTools()).tools.find((t) => t.name === "stackport_remove_project_domain");
  assert.equal(tool?.annotations?.destructiveHint, true);
  assert.match(tool?.description ?? "", /^DESTRUCTIVE/);

  const wrong = await h.call({ projectId: project.id, domainId: drop.id, confirmDomain: "keep.rm-test.example.com" });
  assert.equal(wrong.isError, true);
  assert.match(wrong.text, /confirmDomain must be exactly "drop\.rm-test\.example\.com"/);

  const preview = await h.call({ projectId: project.id, domainId: drop.id, confirmDomain: "DROP.rm-test.example.com" });
  assert.equal(preview.body?.requiresConfirmation, true);
  assert.match(String(preview.body?.summary), /1 other hostname stay/);
  assert.equal(listProjectDomains(project.id).length, 2, "the preview removed nothing");

  const other = await h.call({ projectId: project.id, domainId: keep.id, confirmDomain: "keep.rm-test.example.com", confirmationId: preview.body?.confirmationId });
  assert.equal(other.isError, true, "the confirmation belongs to the hostname it described");
  assert.equal(listProjectDomains(project.id).length, 2);

  const again = await h.call({ projectId: project.id, domainId: drop.id, confirmDomain: "drop.rm-test.example.com" });
  const done = await h.call({ projectId: project.id, domainId: drop.id, confirmDomain: "drop.rm-test.example.com", confirmationId: again.body?.confirmationId });
  assert.equal(done.isError, false, done.text);
  assert.equal(done.body?.removed, "drop.rm-test.example.com");
  assert.deepEqual(listProjectDomains(project.id).map((d) => d.domain), ["keep.rm-test.example.com"]);
  await h.close();
});

test("a token limited to another group cannot remove a project's URL, and an unknown domain is refused", async () => {
  const project = createProject({ name: "rm-2", sourceType: "upload", groupName: "rm-a" });
  const domain = addProjectDomain(project.id, "only.rm-test.example.com", false);
  const h = await connect(token({ projectGroup: "rm-b" }));
  const outside = await h.call({ projectId: project.id, domainId: domain.id, confirmDomain: domain.domain });
  assert.equal(outside.isError, true);
  assert.equal(listProjectDomains(project.id).length, 1);
  const allowed = await connect(token({ projectGroup: "rm-a" }));
  const unknown = await allowed.call({ projectId: project.id, domainId: domain.id + 999, confirmDomain: "x.example.com" });
  assert.match(unknown.text, /Domain not found/);
  const preview = await allowed.call({ projectId: project.id, domainId: domain.id, confirmDomain: domain.domain });
  assert.match(String(preview.body?.summary), /only hostname, so the project will have no URL/);
  await h.close(); await allowed.close();
});
