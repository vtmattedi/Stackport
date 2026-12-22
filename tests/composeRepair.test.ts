import { legacyProjectInsert } from "./helpers/instances";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import * as fs from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import app from "../src/app";
import { initializeDatabase, getDatabase, closeDatabase } from "../src/config/database";
import { encryptSecret } from "../src/shared/crypto";
import { suggestComposePortRepair } from "../src/modules/deployments/compose/repair";
import type { ComposeRepairPreview } from "../src/modules/deployments/composeRepair";
import { getInstance } from "../src/modules/projects/instances";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { GithubClient, setDefaultGithubClientForTests } from "../src/modules/github/client";
import { replaceRepositories, saveApp, upsertInstallation } from "../src/modules/github/store";
import { projectRepoDir } from "../src/modules/projects/workspace";

const source = '# authored\r\nservices:\r\n  web:\r\n    image: "nginx:${TAG:-alpine}"\r\n    ports: ["8080:80/tcp"] # web traffic';
const fixed = source.replace('ports: ["8080:80/tcp"]', 'expose: ["80"]');
const routedSource = "services:\n  web:\n    image: nginx\n    network_mode: service:sidecar\n    ports: ['8080:80']\n  sidecar:\n    image: alpine\n";
const repo = "acme/site";
const branch = "release/current";
const ref = `refs/heads/${branch}`;
const refId = "fixture-pinned-branch";
const pat = "fixture-project-token";
const readToken = "fixture-read-token";
const writeToken = "fixture-write-token";
const commitSha = "a".repeat(40);
let server: Server;
let githubClient: GithubClient;
let base: string;
let session: string;
let credentialId: number;
let fixtureHead: string;
let remoteHead: string;
let allowWrite = true;
let writes: Array<{ bearer: string | null; input: { branch: { id: string }; expectedHeadOid: string; fileChanges: { additions: { path: string; contents: string }[] } } }> = [];
const grants: unknown[] = [];
const hasCompose = (() => {
  try { execFileSync("docker", ["compose", "version"], { stdio: "ignore" }); return true; }
  catch { return false; }
})();

function git(directory: string, ...args: string[]): string {
  return execFileSync("git", ["-C", directory, "-c", "core.autocrlf=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

before(async () => {
  const db = initializeDatabase();
  const root = path.dirname(process.env["SQLITE_PATH"]!);
  const sourceDir = path.join(root, "source");
  fs.mkdirSync(sourceDir);
  fs.mkdirSync(path.join(root, "acme"));
  git(sourceDir, "init", "--initial-branch=main");
  fs.writeFileSync(path.join(sourceDir, "compose.yml"), source);
  fs.writeFileSync(path.join(sourceDir, "compose-routed.yml"), routedSource);
  git(sourceDir, "add", "compose.yml", "compose-routed.yml");
  git(sourceDir, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-m", "compose");
  git(sourceDir, "branch", branch);
  fixtureHead = git(sourceDir, "rev-parse", "HEAD");
  remoteHead = fixtureHead;
  git(sourceDir, "clone", "--bare", ".", path.join(root, "acme", "site.git"));

  credentialId = Number(db.prepare("INSERT INTO credentials (type, alias, secret_enc) VALUES ('github', 'compose repair PAT', ?)")
    .run(encryptSecret(pat)).lastInsertRowid);
  githubClient = new GithubClient({
    apiUrl: "https://api.example.test",
    webUrl: pathToFileURL(root).href,
    fetchImpl: async (url, init) => {
      const pathname = new URL(String(url)).pathname;
      if (pathname === `/repos/${repo}/git/ref/heads/${branch}`) {
        return Response.json({ ref, node_id: refId, object: { sha: remoteHead } });
      }
      if (pathname === "/app/installations/42/access_tokens") {
        const grant = JSON.parse(String(init?.body));
        grants.push(grant);
        const contents = grant.permissions.contents;
        return Response.json({ token: contents === "write" ? writeToken : readToken, permissions: { contents }, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
      }
      assert.equal(pathname, "/graphql");
      const input = JSON.parse(String(init?.body)).variables.input;
      const bearer = new Headers(init?.headers).get("authorization");
      if (!allowWrite) return Response.json({ errors: [{ type: "FORBIDDEN", message: "Read-only token" }] });
      if (input.expectedHeadOid !== remoteHead) return Response.json({ errors: [{ message: "Expected branch to point to head before commit" }] });
      writes.push({ bearer, input });
      return Response.json({ data: { createCommitOnBranch: { commit: { oid: commitSha } } } });
    },
  });
  setDefaultGithubClientForTests(githubClient);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/instances`;
  session = issueAuthToken("admin");
});

after(async () => {
  setDefaultGithubClientForTests(null);
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDatabase();
});

function project(sourceType: "github" | "upload", assigned: number | null): number {
  const db = getDatabase();
  return Number(legacyProjectInsert(db, "INSERT INTO projects (name, source_type, github_repo, desired_branch, compose_file, github_credential_id) VALUES (?, ?, ?, ?, 'compose.yml', ?)")
    .run(`compose-${sourceType}`, sourceType, sourceType === "github" ? repo : null, sourceType === "github" ? branch : null, assigned).lastInsertRowid);
}

function call(id: number, operation: "preview" | "publish", body?: unknown, auth = session): Promise<Response> {
  return fetch(`${base}/${id}/compose-repair/${operation}`, {
    method: "POST", headers: { Authorization: `Bearer ${auth}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function review(id: number): Promise<ComposeRepairPreview> {
  const response = await call(id, "preview");
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json() as ComposeRepairPreview;
  assert.equal(result.validation?.ok, true, JSON.stringify(result.validation));
  assert.ok(result.patch);
  return result;
}

test("repair changes only the literal port tokens and leaves uncertain mappings for the operator", () => {
  const result = suggestComposePortRepair(source);
  assert.equal(result.content, fixed);
  assert.deepEqual(result.changes, [{ service: "web", containerPorts: [80] }]);
  for (const mapping of ["'${HOST_PORT}:80'", '"8080:80/udp"', '"8000-8002:80-82"', '"127.0.0.1:8080:80"']) {
    const original = `services: { web: { image: nginx, ports: [${mapping}] } }`;
    assert.equal(suggestComposePortRepair(original).content, original);
  }
  assert.deepEqual(suggestComposePortRepair("services: { web: { image: nginx, expose: [80], ports: ['8080:80'] } }").changes, []);
});

test("multiline port scalars are left for manual review", () => {
  for (const style of ["|-", ">-"]) {
    const original = `services:\r\n  web:\r\n    ports:\r\n      - ${style}\r\n        8080:80\r\n    image: nginx\r\n`;
    const result = suggestComposePortRepair(original);
    assert.equal(result.content, original);
    assert.deepEqual(result.changes, []);
    assert.match(result.note ?? "", /single-line/);
  }
});

test("uploaded projects receive an applicable patch without touching the saved Compose file", { skip: !hasCompose }, async () => {
  const id = project("upload", null);
  const dir = projectRepoDir(getInstance(id)!);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "compose.yml"), source);
  const result = await review(id);
  assert.equal(result.confirmationId, null);
  assert.equal(fs.readFileSync(path.join(dir, "compose.yml"), "utf8"), source);
  fs.writeFileSync(path.join(dir, "compose.patch"), result.patch!);
  git(dir, "apply", "--check", "compose.patch");
  git(dir, "apply", "compose.patch");
  assert.equal(fs.readFileSync(path.join(dir, "compose.yml"), "utf8"), fixed);
});

test("the repair clone uses the default deployment credential despite a legacy webhook credential", { skip: !hasCompose }, async () => {
  const id = project("github", null);
  const db = getDatabase();
  const legacy = db.prepare("INSERT INTO credentials (type, alias, secret_enc) VALUES ('webhook', 'legacy', ?)")
    .run(encryptSecret("fixture-webhook")).lastInsertRowid;
  const token = "fixture-default-read";
  db.prepare("INSERT INTO credentials (type, alias, username, secret_enc, is_default) VALUES ('github', 'default', 'fixture', ?, 1)")
    .run(encryptSecret(token));
  db.prepare("UPDATE projects SET credential_id = ? WHERE id = (SELECT project_id FROM project_instances WHERE id = ?)").run(legacy, id);

  const authHeaders: (string | undefined)[] = [];
  const gitRemote = createServer((req, res) => {
    authHeaders.push(req.headers.authorization);
    res.writeHead(403).end();
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => gitRemote.once("listening", resolve));
  setDefaultGithubClientForTests(new GithubClient({
    apiUrl: githubClient.apiUrl,
    webUrl: `http://127.0.0.1:${(gitRemote.address() as AddressInfo).port}`,
  }));
  try {
    assert.equal((await call(id, "preview")).status, 409);
    assert.deepEqual(authHeaders, [`Basic ${Buffer.from(`fixture:${token}`).toString("base64")}`]);
  } finally {
    setDefaultGithubClientForTests(githubClient);
    await new Promise<void>((resolve) => gitRemote.close(() => resolve()));
  }
  const result = await review(id);
  assert.equal(result.confirmationId, null);
  assert.match(result.publishUnavailable ?? "", /Assign a GitHub token/);
});

test("a project PAT publishes only the reviewed file to the pinned ref and rejects stale or reused reviews", { skip: !hasCompose }, async () => {
  const id = project("github", credentialId);
  const result = await review(id);
  assert.equal(result.branch, branch);
  assert.equal(result.head, fixtureHead);
  assert.ok(result.confirmationId);
  const otherSession = issueAuthToken("admin");
  assert.equal((await call(id, "publish", { confirmationId: result.confirmationId }, otherSession)).status, 409);

  remoteHead = "b".repeat(40);
  const stale = await call(id, "publish", { confirmationId: result.confirmationId });
  assert.equal(stale.status, 409);
  assert.match(await stale.text(), /pinned branch changed/i);
  assert.equal(writes.length, 0);
  remoteHead = fixtureHead;

  const fresh = await review(id);
  const published = await call(id, "publish", { confirmationId: fresh.confirmationId, branch: "main", content: "different content" });
  assert.equal(published.status, 200, await published.clone().text());
  assert.equal((await published.json() as { commitSha: string }).commitSha, commitSha);
  assert.equal(writes[0].bearer, `Bearer ${pat}`);
  assert.deepEqual(writes[0].input.branch, { id: refId });
  assert.equal(writes[0].input.expectedHeadOid, fixtureHead);
  assert.deepEqual(writes[0].input.fileChanges.additions, [{ path: "compose.yml", contents: Buffer.from(fixed).toString("base64") }]);
  assert.equal((await call(id, "publish", { confirmationId: fresh.confirmationId })).status, 409);

  allowWrite = false;
  const denied = await call(id, "publish", { confirmationId: (await review(id)).confirmationId });
  assert.equal(denied.status, 403);
  assert.match(await denied.text(), /write access and the pinned branch's rules/);
  allowWrite = true;
});

test("ingress changes invalidate a review and routed Compose must pass validation", { skip: !hasCompose }, async () => {
  const id = project("github", credentialId);
  const db = getDatabase();
  db.prepare("UPDATE project_instances SET compose_file = 'compose-routed.yml' WHERE id = ?").run(id);
  const previous = await review(id);
  assert.ok(previous.confirmationId);
  db.prepare("INSERT INTO project_domains (instance_id, domain, service, container_port) VALUES (?, 'routed.example.test', 'web', 80)").run(id);
  const stale = await call(id, "publish", { confirmationId: previous.confirmationId });
  assert.equal(stale.status, 409);
  assert.match(await stale.text(), /ingress settings changed/);

  const response = await call(id, "preview");
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json() as ComposeRepairPreview;
  assert.equal(result.validation?.ok, false);
  assert.match(result.validation?.issues.join("\n") ?? "", /ingress routes/);
  assert.equal(result.confirmationId, null);
  assert.match(result.patch ?? "", /expose/);
  assert.doesNotMatch(result.patch ?? "", /stackport-proxy/);

  db.prepare("UPDATE project_domains SET service = 'sidecar' WHERE instance_id = ?").run(id);
  const validRoute = await review(id);
  assert.ok(validRoute.confirmationId);
  assert.doesNotMatch(validRoute.patch ?? "", /stackport-proxy/);
});

test("ordinary App tokens stay read-only and the approved repair mints a token for one repository", { skip: !hasCompose }, async () => {
  const id = project("github", credentialId);
  const installation = { installationId: 42, accountId: 7, accountLogin: "acme", accountType: "Organization", suspended: false };
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  saveApp({
    appId: 9, slug: "fixture", name: "Fixture", clientId: "fixture", ownerLogin: "acme", ownerType: "Organization", isPublic: false,
    htmlUrl: "https://example.test", registeredOrigin: "https://stackport.example.test", modules: [],
  }, { privateKey, webhookSecret: "fixture", clientSecret: "fixture" });
  upsertInstallation({ ...installation, permissions: { contents: "read", deployments: "write" } }, true);
  replaceRepositories(42, [{ installationId: 42, repositoryId: 101, fullName: repo, defaultBranch: "main", isPrivate: true, archived: false }]);
  getDatabase().prepare("UPDATE projects SET github_auth_mode = 'app', github_installation_id = 42, github_repository_id = 101 WHERE id = (SELECT project_id FROM project_instances WHERE id = ?)").run(id);
  const unavailable = await review(id);
  assert.equal(unavailable.confirmationId, null, "read-only App cannot fall back to the PAT");
  assert.match(unavailable.publishUnavailable ?? "", /Contents/);

  upsertInstallation({ ...installation, permissions: { contents: "write", deployments: "write" } }, true);
  const result = await review(id);
  assert.ok(result.confirmationId);
  const published = await call(id, "publish", { confirmationId: result.confirmationId });
  assert.equal(published.status, 200, await published.clone().text());
  assert.deepEqual(grants, [{ permissions: { contents: "read", deployments: "write" } }, { repository_ids: [101], permissions: { contents: "write" } }]);
  assert.equal(writes.at(-1)?.bearer, `Bearer ${writeToken}`);
});
