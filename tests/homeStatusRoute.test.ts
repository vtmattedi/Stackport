import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { initializeDatabase, closeDatabase } from "../src/config/database";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { SESSION_COOKIE } from "../src/modules/identity/sessionCookie";
import { statusHub } from "../src/modules/status/hub";
import { setStatusStreamEnabled } from "../src/modules/status/settings";
import { matchRule } from "../src/modules/peers/gateway";
import type { StatusSnapshot } from "../src/modules/status/types";

test("local Home status is not part of the peer proxy allow-list", () => {
  assert.equal(matchRule("GET", "/peers/local-status"), null);
});

test("Home status requires a session, works with external streaming disabled, and preserves exact groups and freshness", async t => {
  initializeDatabase();
  const { default: app } = await import("../src/app");
  setStatusStreamEnabled(false);
  const longGroup = "x".repeat(90);
  const snapshot: StatusSnapshot = {
    host: null, actions: [], alerts: [],
    projects: [{ id: 1, name: "sample", group: "x".repeat(79) + "…", state: "ready", reason: null, containers: { running: 1, total: 1 }, health: "none", lastCheckedAt: null, traffic: null }],
  };
  const current = t.mock.method(statusHub, "current", async () => snapshot);
  t.mock.method(statusHub, "rawGroups", () => new Map([[1, longGroup]]));
  t.mock.method(statusHub, "ageSeconds", () => 3);
  const fresh = t.mock.method(statusHub, "hasFreshSnapshot", () => false);
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>(resolve => server.once("listening", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/peers/local-status`;
    assert.equal((await fetch(url)).status, 401);
    assert.equal(current.mock.callCount(), 0);
    const token = issueAuthToken("admin");
    const headers = { Cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}`, "X-Requested-With": "stackport" };
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const result = await response.json() as { projects: { group: string }[]; ageSeconds: number; stale: boolean; observedAt: number };
    assert.equal(result.projects[0]?.group, longGroup);
    assert.equal(result.ageSeconds, 3);
    assert.equal(result.stale, true);
    assert.ok(Number.isFinite(result.observedAt));
    fresh.mock.mockImplementation(() => true);
    const freshResponse = await fetch(url, { headers });
    assert.equal((await freshResponse.json() as { stale: boolean }).stale, false);
    current.mock.mockImplementation(async () => { throw new Error("synthetic failure"); });
    const unavailable = await fetch(url, { headers });
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(await unavailable.text(), /synthetic failure/);
  } finally {
    await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
    closeDatabase();
  }
});
