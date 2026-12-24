import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { getDatabase, initializeDatabase } from "../src/config/database";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { listActivity } from "../src/modules/observability/activity";
import { activityText } from "../src/modules/observability/activityText";
import { pushAuditEntry } from "../src/shared/auditStore";
import { createProject } from "./helpers/instances";
import app from "../src/app";

let server: Server;
let base: string;
const at = (minutes: number): string => new Date(Date.UTC(2026, 0, 1, 12, minutes)).toISOString();

function run(id: string, instanceId: number | null, kind: string, status: string, minute: number, trigger = "manual"): void {
  getDatabase().prepare(`INSERT INTO actions (id, key, kind, instance_id, status, triggered_by, commit_message, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, instanceId === null ? "system:certbot:shop.example.com:renew" : `project:${instanceId}:repo`, kind, instanceId, status, trigger, "Fix totals", at(minute), status === "running" ? null : at(minute + 1));
}

before(async () => {
  initializeDatabase();
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const shop = createProject({ name: "activity-shop", sourceType: "upload" });
  run("run-ok", shop.id, "deploy", "success", 1);
  run("run-bad", shop.id, "deploy", "failed", 10, "webhook");
  run("run-cert", null, "certbot-renew", "success", 12);
  run("run-now", shop.id, "restart", "running", 20);
  pushAuditEntry({ ts: at(2), actor: "admin", action: "project.deploy", target: String(shop.id), result: "ok" });
  pushAuditEntry({ ts: at(3), actor: "admin", action: "project.env-update", target: `${shop.id}:.env`, result: "ok" });
  pushAuditEntry({ ts: at(4), actor: "mallory", action: "login", target: "admin", result: "fail" });
  pushAuditEntry({ ts: at(5), actor: "token:x", action: "mcp.tool", target: "stackport_list_projects", result: "ok" });
  pushAuditEntry({ ts: at(6), actor: "admin", action: "project.create", target: "activity-shop", result: "ok", meta: { projectId: shop.projectId } });
});
after(() => { server.close(); });

const mine = (options = {}) => listActivity({ limit: 100, ...options }).items.filter((item) => item.at < at(30));
const line = (item: { subject: string; text: string }): string => `${item.subject} ${item.text}`;

test("runs, changes and sign-ins share one timeline, newest first", () => {
  assert.deepEqual(mine().map(line), [
    "activity-shop is restarting", "shop.example.com certificate renewed", "activity-shop deploy failed", "activity-shop created",
    "mallory failed to sign in", "activity-shop variables changed", "activity-shop deployed",
  ]);
});

test("a run and the audit line written when it ended are one entry, with the person on it", () => {
  const deploys = mine({ kind: "deploy" }).filter((item) => item.action === "deploy");
  assert.deepEqual(deploys.map(({ actor, trigger, ok }) => ({ actor, trigger, ok })), [
    { actor: null, trigger: "webhook", ok: false }, { actor: "admin", trigger: "manual", ok: true },
  ]);
});

test("reads are left out unless asked for", () => {
  assert.equal(mine().some(({ action }) => action === "mcp.tool"), false);
  assert.equal(mine({ includeReads: true }).some(({ action }) => action === "mcp.tool"), true);
});

test("it filters by the words shown and continues where a page ended", () => {
  assert.deepEqual(mine({ q: "variables shop" }).map(({ action }) => action), ["project.env-update"]);
  assert.deepEqual(mine({ kind: "sign-in" }).map(line), ["mallory failed to sign in"]);
  const first = listActivity({ limit: 2, before: at(30) });
  const second = listActivity({ limit: 2, before: first.next! });
  assert.deepEqual([...first.items, ...second.items].map(({ id }) => id), mine({ before: at(30) }).slice(0, 4).map(({ id }) => id));
});

test("what an app did over MCP is one entry about its project, also for runs recorded without it", () => {
  const app = createProject({ name: "activity-app", sourceType: "upload" });
  getDatabase().prepare("INSERT INTO actions (id, key, kind, instance_id, status, triggered_by, started_at, finished_at) VALUES ('run-mcp', ?, 'recreate', NULL, 'success', 'mcp', ?, ?)")
    .run(`project:${app.id}:repo`, "2026-02-01T10:00:00.000Z", "2026-02-01T10:01:00.000Z");
  pushAuditEntry({ ts: "2026-02-01T10:00:00.000Z", actor: "token:ci#1", action: "mcp.write", target: "stackport_restart_instance", result: "ok", meta: { instanceId: app.id, actionId: "run-mcp" } });
  pushAuditEntry({ ts: "2026-02-01T10:01:00.000Z", actor: "token:ci#1", action: "mcp.write.restart.finished", target: String(app.id), result: "ok" });
  const items = listActivity({ q: "activity-app", limit: 100 }).items;
  assert.deepEqual(items.map((item) => ({ line: line(item), actor: item.actor })), [{ line: "activity-app deployed, all containers", actor: "token:ci#1" }]);
});

test("an instance that was removed keeps its name", () => {
  getDatabase().prepare("INSERT INTO actions (id, key, kind, status, triggered_by, started_at, finished_at) VALUES ('run-gone', 'project:9999:repo', 'instance-remove', 'success', 'manual', ?, ?)")
    .run("2026-02-02T10:00:00.000Z", "2026-02-02T10:00:05.000Z");
  pushAuditEntry({ ts: "2026-02-02T10:00:05.000Z", actor: "admin", action: "instance.delete", target: "shop-staging", result: "ok", meta: { instanceId: 9999 } });
  assert.deepEqual(listActivity({ limit: 100 }).items.filter(({ at }) => at.startsWith("2026-02-02")).map(line), ["shop-staging removed"]);
});

test("two runs close together each get the person who started them", () => {
  const pair = createProject({ name: "activity-pair", sourceType: "upload" });
  const second = (s: number) => `2026-02-03T10:00:${String(s).padStart(2, "0")}.000Z`;
  for (const [id, from, to] of [["pair-1", 0, 5], ["pair-2", 8, 12]] as const) {
    getDatabase().prepare("INSERT INTO actions (id, key, kind, instance_id, status, triggered_by, started_at, finished_at) VALUES (?, ?, 'restart', ?, 'success', 'manual', ?, ?)")
      .run(id, `project:${pair.id}:repo`, pair.id, second(from), second(to));
  }
  pushAuditEntry({ ts: second(5), actor: "ana", action: "project.restart", target: String(pair.id), result: "ok" });
  pushAuditEntry({ ts: second(12), actor: "bo", action: "project.restart", target: String(pair.id), result: "ok" });
  assert.deepEqual(listActivity({ q: "activity-pair", limit: 100 }).items.map(({ actor }) => actor), ["bo", "ana"]);
});

test("entries of the same moment are not lost between pages, and keep their id when newer ones arrive", () => {
  const ts = "2026-02-04T10:00:00.000Z";
  for (const target of ["a", "b", "c", "c"]) pushAuditEntry({ ts, actor: "admin", action: "credential.create", target, result: "ok" });
  const all = listActivity({ q: "credential.create", limit: 100 }).items.map(({ id }) => id);
  assert.equal(new Set(all).size, 4);
  const paged: string[] = [];
  let next: string | null | undefined;
  do { const page = listActivity({ q: "credential.create", limit: 1, before: next ?? undefined }); paged.push(...page.items.map(({ id }) => id)); next = page.next; } while (next);
  assert.deepEqual(paged, all);
  pushAuditEntry({ ts: "2026-02-05T10:00:00.000Z", actor: "admin", action: "credential.delete", target: "a", result: "ok" });
  assert.deepEqual(listActivity({ q: "credential.create", limit: 100 }).items.map(({ id }) => id), all);
});

test("opened log streams do not push out what was changed", () => {
  pushAuditEntry({ ts: "2026-02-06T10:00:00.000Z", actor: "admin", action: "domain.add", target: "kept.example.com", result: "ok" });
  for (let i = 0; i < 1_200; i++) pushAuditEntry({ ts: "2026-02-06T11:00:00.000Z", actor: "admin", action: "system.logs-stream-open", target: `c${i}`, result: "ok" });
  assert.equal(listActivity({ q: "kept.example.com" }).items.length, 1);
});

test("an action without a phrase still shows by its recorded name", () => {
  assert.equal(activityText("something.new", true), "something.new");
  assert.equal(activityText("project.tcp-exposure-add", false), "public port could not be opened");
});

test("the route needs a login and refuses an unknown kind", async () => {
  const headers = { Authorization: `Bearer ${issueAuthToken("admin")}` };
  assert.equal((await fetch(`${base}/api/logs/activity`)).status, 401);
  assert.equal((await fetch(`${base}/api/logs/activity?kind=everything`, { headers })).status, 400);
  const body = await (await fetch(`${base}/api/logs/activity?limit=3`, { headers })).json() as { items: unknown[]; next: string };
  assert.equal(body.items.length, 3);
  assert.ok(body.next);
});
