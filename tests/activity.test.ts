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
    .run(id, instanceId === null ? "system:certbot:shop.example.com" : `project:${instanceId}:repo`, kind, instanceId, status, trigger, "Fix totals", at(minute), status === "running" ? null : at(minute + 1));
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
