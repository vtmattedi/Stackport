import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { Server as SocketIOServer } from "socket.io";
import WebSocket from "ws";
import { closeDatabase, initializeDatabase } from "../src/config/database";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { SESSION_COOKIE } from "../src/modules/identity/sessionCookie";
import { createProject } from "../src/modules/projects/operations";
import { healthChecker } from "../src/modules/deployments/health";
import { StatusHub, statusHub } from "../src/modules/status/hub";
import { scopeSnapshot } from "../src/modules/status/scope";
import type { CollectedState } from "../src/modules/status/collect";
import type { StatusSnapshot } from "../src/modules/status/types";
import { SocketManager } from "../src/transports/socket/manager";
import { mayActOn } from "../src/transports/mcp/writeTools";
import { getAuditEntries } from "../src/shared/auditStore";

function fixtureSnapshot(projectId: number, group: string): CollectedState {
  const snapshot: StatusSnapshot = {
    host: null, actions: [], alerts: [],
    projects: [{ id: projectId, name: "Example project", group, state: "ready", containers: { running: 1, total: 1 },
      health: "ok", lastCheckedAt: "2026-12-07T00:00:00.000Z", traffic: null }],
  };
  return { snapshot, conditions: [], groups: new Map([[projectId, group]]) };
}

function adminSocket(url: string, token: string) {
  const ws = new WebSocket(url);
  const events = new Map<string, unknown>();
  ws.on("message", (raw) => {
    const text = String(raw);
    if (text.startsWith("0")) ws.send("40" + JSON.stringify({ token }));
    else if (text.startsWith("40")) {
      ws.send('42["subscribe","projects"]');
      ws.send('42["subscribe","home"]');
    } else if (text.startsWith("42")) {
      const [event, data] = JSON.parse(text.slice(2)) as [string, unknown];
      events.set(event, data);
    } else if (text === "2") ws.send("3");
  });
  return { ws, events };
}

async function until(predicate: () => boolean) {
  for (let attempt = 0; attempt < 80 && !predicate(); attempt++) await delay(25);
  assert.ok(predicate(), "Expected the server to publish the new view");
}

test("organization updates reach other dashboard sessions and exact group readers while retaining runtime samples", { timeout: 10_000 }, async (t) => {
  initializeDatabase();
  const project = createProject({ name: "Example project", sourceType: "upload", groupName: "Team" });
  const capture = t.mock.method(statusHub as unknown as { collector: () => Promise<CollectedState> }, "collector",
    async () => fixtureSnapshot(project.id, "Team"));
  const health = t.mock.method(healthChecker, "schedule", () => undefined);
  await statusHub.refresh();
  const freshness = statusHub.peek()?.projects[0].lastCheckedAt;
  const { default: app } = await import("../src/app");
  const server = createServer(app);
  const sockets = new SocketIOServer(server);
  const manager = new SocketManager(sockets);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const readerToken = issueAuthToken("admin");
  const writerToken = issueAuthToken("admin");
  const endpoint = `ws://${address}/socket.io/?EIO=4&transport=websocket`;
  const reader = adminSocket(endpoint, readerToken);
  const clients = [reader];
  const inventory = (client = reader) => client.events.get("data:projects") as { groupName: string | null; classification: { purpose: string } | null }[] | undefined;
  const home = (client = reader) => client.events.get("data:home") as { projects: { group: string | null; classification: { purpose: string } | null; lastCheckedAt: string | null }[] } | undefined;
  const path = `http://${address}/api/projects/${project.id}`;
  const patch = (body: object, token?: string) => fetch(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "X-Requested-With": "stackport", ...(token ? { Cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` } : {}) },
    body: JSON.stringify(body),
  });
  try {
    await until(() => inventory()?.[0]?.groupName === "Team" && home()?.projects[0].group === "Team");
    const labels = { purpose: "Research", environment: "test", tags: ["ops"] };
    assert.equal((await patch({ classification: labels })).status, 401);
    assert.equal((await patch({ classification: labels }, writerToken)).status, 200);
    await until(() => inventory()?.[0]?.classification?.purpose === "Research" && home()?.projects[0].classification?.purpose === "Research");
    assert.equal(home()?.projects[0].lastCheckedAt, freshness);
    assert.equal(capture.mock.callCount(), 1);
    assert.equal(health.mock.callCount(), 0);
    assert.equal(scopeSnapshot(statusHub.peek()!, { group: "Team" }, statusHub.rawGroups()).projects.length, 1);
    assert.equal(scopeSnapshot(statusHub.peek()!, { group: "Research" }, statusHub.rawGroups()).projects.length, 0);
    assert.equal((await patch({ groupName: "team" }, writerToken)).status, 200);
    await until(() => inventory()?.[0]?.groupName === "team" && home()?.projects[0].group === "team");
    assert.equal(scopeSnapshot(statusHub.peek()!, { group: "Team" }, statusHub.rawGroups()).projects.length, 0);
    assert.equal(scopeSnapshot(statusHub.peek()!, { group: "team" }, statusHub.rawGroups()).projects.length, 1);
    assert.equal(mayActOn({ projectGroup: "Team" }, { groupName: inventory()?.[0]?.groupName ?? null }), false);
    assert.equal(home()?.projects[0].lastCheckedAt, freshness);
    reader.ws.close();
    const reconnected = adminSocket(endpoint, readerToken);
    clients.push(reconnected);
    await until(() => inventory(reconnected)?.[0]?.groupName === "team" && home(reconnected)?.projects[0].classification?.purpose === "Research");
    assert.equal(getAuditEntries().filter(({ action }) => action === "project.update").length, 2);
  } finally {
    for (const { ws } of clients) ws.terminate();
    manager.stop();
    statusHub.stop();
    await new Promise<void>((resolve) => sockets.close(() => resolve()));
    closeDatabase();
  }
});

test("an in-flight sample cannot restore a project's old scope after a move", async () => {
  const first = fixtureSnapshot(1, "Team");
  let complete: (value: CollectedState) => void = () => {};
  let collect = async () => first;
  const hub = new StatusHub(() => collect());
  await hub.refresh();
  collect = () => new Promise((resolve) => { complete = resolve; });
  const inFlight = hub.refresh();
  hub.organizationChanged(new Map([[1, "Other"]]));
  assert.equal(hub.rawGroups().get(1), "Other");
  complete(fixtureSnapshot(1, "Team"));
  await inFlight;
  assert.equal(hub.rawGroups().get(1), "Other");
  assert.equal(hub.peek()?.projects[0].group, "Other");
  hub.stop();
});
