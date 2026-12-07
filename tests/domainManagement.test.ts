import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import app from "../src/app";
import { closeDatabase, getDatabase, initializeDatabase } from "../src/config/database";
import { Hostinger } from "../src/modules/domainManagement/hostinger";
import { DnsManager } from "../src/modules/domainManagement/manager";
import type { DnsRecordSet } from "../src/modules/domainManagement/provider";
import { createApiToken, revokeApiToken } from "../src/modules/identity/apiTokens";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { addManagedDomain } from "../src/modules/ingress/managedDomains";
import { setDnsZone } from "../src/modules/domainManagement/manager";
import { getHostingerSettings, setHostingerSettings } from "../src/modules/domainManagement/settings";
import { HostingerUsageMonitor } from "../src/modules/domainManagement/usageMonitor";
import { encryptSecret } from "../src/shared/crypto";

let server: Server;
let base: string;
let providerCredentialId: number;
before(async () => {
  initializeDatabase();
  providerCredentialId = Number(getDatabase().prepare("INSERT INTO credentials (type, alias, secret_enc) VALUES ('hostinger', 'hostinger-test', ?)")
    .run(encryptSecret("provider-fixture")).lastInsertRowid);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/domain-management`;
});
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDatabase();
});

test("Hostinger lists VPSs from a selected vault key before enabling domain search", async (t) => {
  const admin = issueAuthToken("hostinger-admin");
  const headers = { Authorization: `Bearer ${admin}`, "Content-Type": "application/json" };
  const search = () => fetch(`${base}/search`, { method: "POST", headers, body: JSON.stringify({ domain: "example", tlds: ["com"] }) });
  const save = (settings: object) => fetch(`${base}/hostinger`, { method: "PUT", headers, body: JSON.stringify(settings) });
  const listVps = (credentialId: number, signedIn = true) => fetch(`${base}/hostinger/vps`, {
    method: "POST", headers: signedIn ? headers : { "Content-Type": "application/json" }, body: JSON.stringify({ credentialId }),
  });
  const credentialBase = base.replace(/domain-management$/, "credentials");
  const addCredential = (type: string, alias: string, secret: string) => fetch(credentialBase, {
    method: "POST", headers, body: JSON.stringify({ type, alias, secret }),
  });
  const originalFetch = globalThis.fetch;
  const providerRequests: { url: string; authorization: string | null }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (!url.startsWith("https://developers.hostinger.com/")) return originalFetch(url, init);
    providerRequests.push({ url, authorization: new Headers(init?.headers).get("Authorization") });
    if (url.endsWith("/api/vps/v1/virtual-machines")) return Response.json([{ id: 1234, hostname: "test-vps.example", bandwidth: 100 }]);
    return Response.json([{ domain: "example.com", is_available: true, is_premium: false }]);
  });

  const generic = await addCredential("api_key", "resend-test", "unrelated-secret");
  assert.equal(generic.status, 201);
  const { id: genericId } = await generic.json() as { id: number };
  const hostinger = await addCredential("hostinger", "hostinger-vps-test", "provider-fixture");
  assert.equal(hostinger.status, 201);
  const credential = await hostinger.json() as { id: number; type: string };
  assert.equal(credential.type, "hostinger");
  assert.doesNotMatch(JSON.stringify(credential), /provider-fixture|secret_enc/);
  const { revision } = getHostingerSettings();
  assert.equal((await listVps(credential.id, false)).status, 401);
  assert.equal((await search()).status, 409);
  assert.equal((await save({ enabled: true, credentialId: null, vpsId: null, revision, token: "raw-token" })).status, 400);
  assert.equal((await listVps(genericId)).status, 400);
  assert.equal((await save({ enabled: true, credentialId: genericId, vpsId: null, revision })).status, 400);
  assert.deepEqual(providerRequests, []);
  const vps = await listVps(credential.id);
  assert.equal(vps.status, 200);
  assert.deepEqual(await vps.json(), { servers: [{ id: 1234, hostname: "test-vps.example" }] });

  const enabled = await save({ enabled: true, credentialId: credential.id, vpsId: 1234, revision });
  assert.equal(enabled.status, 200);
  const settings = await enabled.json() as ReturnType<typeof getHostingerSettings>;
  assert.equal(settings.credentialId, credential.id);
  assert.equal(settings.vpsId, 1234);
  assert.equal(settings.revision, revision + 1);
  assert.doesNotMatch(JSON.stringify(settings), /provider-fixture|secret_enc/);
  assert.equal(getDatabase().prepare(`SELECT h.token_enc = c.secret_enc FROM hostinger_settings h
    JOIN credentials c ON c.id = h.credential_id`).pluck().get(), 1);
  const credentialUrl = `${credentialBase}/${credential.id}`;
  assert.equal((await fetch(credentialUrl, { method: "DELETE", headers })).status, 409);
  assert.deepEqual(await (await search()).json(), { results: [{ domain: "example.com", is_available: true, is_premium: false }] });
  assert.deepEqual(providerRequests, [
    { url: "https://developers.hostinger.com/api/vps/v1/virtual-machines", authorization: "Bearer provider-fixture" },
    { url: "https://developers.hostinger.com/api/domains/v1/availability", authorization: "Bearer provider-fixture" },
  ]);
  assert.equal((await save({ enabled: false, credentialId: null, vpsId: null, revision: settings.revision })).status, 200);
  assert.equal((await save({ enabled: true, credentialId: credential.id, vpsId: 4321, revision: settings.revision })).status, 409);
  assert.equal(getHostingerSettings().credentialId, null);
  assert.equal(getHostingerSettings().vpsId, null);
  assert.equal((await search()).status, 409);
});

test("Hostinger updates or deletes exactly one record set", async () => {
  const requests: { url: string; method?: string; body: unknown }[] = [];
  const hostinger = new Hostinger("fixture", async (url, init) => {
    requests.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null });
    return init?.method === "GET"
      ? Response.json([{ name: "mail", type: "A", ttl: 3600, records: [{ content: "192.0.2.1" }] }])
      : new Response(null, { status: 204 });
  });
  assert.deepEqual(await hostinger.list("example.test"), [{ name: "mail", type: "A", ttl: 3600, values: ["192.0.2.1"] }]);
  await hostinger.apply("example.test", { operation: "replace", name: "mail", type: "A", ttl: 3600, values: ["192.0.2.2"] });
  await hostinger.apply("example.test", { operation: "delete", name: "mail", type: "A" });
  assert.deepEqual(requests.map(({ method, body }) => [method, body]), [
    ["GET", null], ["PUT", { overwrite: true, zone: [{ name: "mail", type: "A", ttl: 3600, records: [{ content: "192.0.2.2" }] }] }],
    ["DELETE", { filters: [{ name: "mail", type: "A" }] }],
  ]);
  assert.ok(requests.every(({ url }) => url === "https://developers.hostinger.com/api/dns/v1/zones/example.test"));
});

test("DNS approvals are single use and bound to the actor, zone, and provider state", async () => {
  const change = { operation: "replace", name: "mail", type: "A", ttl: 3600, values: ["192.0.2.2"] } as const;
  const requested = { ...change, values: [...change.values] };
  let records: DnsRecordSet[] = [{ name: "mail", type: "A", ttl: 3600, values: ["192.0.2.1"] }];
  let writes = 0;
  const manager = new DnsManager(() => ({ name: "example.test", version: "1", provider: { list: async () => records, apply: async () => {
    writes++;
    records = [{ name: "mail", type: "A", ttl: 3600, values: ["192.0.2.2"] }];
  } } }));
  const preview = await manager.preview(1, "token:owner", requested, false);
  assert.equal(preview.previous, undefined);
  assert.match(preview.warning, /extreme care/i);
  await assert.rejects(manager.approve(1, "admin:other", preview.confirmationId), /invalid/);
  await assert.rejects(manager.approve(2, "token:owner", preview.confirmationId), /invalid/);
  assert.deepEqual(await manager.approve(1, "token:owner", preview.confirmationId), { outcome: "applied" });
  await assert.rejects(manager.approve(1, "token:owner", preview.confirmationId), /invalid/);
  const stale = await manager.preview(1, "token:owner", requested);
  records = [{ name: "mail", type: "A", ttl: 3600, values: ["192.0.2.3"] }];
  await assert.rejects(manager.approve(1, "token:owner", stale.confirmationId), /changed/);
  assert.equal(writes, 1);
});

test("DNS approval reconciles a lost write response, a no-op and a conflict without replaying writes", async () => {
  let writes = 0;
  const mx = { name: "@", type: "MX", ttl: 3600, values: ["10 inbound.example.test."] };
  const initial = { name: "mail", type: "A", ttl: 3600, values: ["192.0.2.1"] };
  const request = { operation: "replace" as const, ...initial, type: "A" as const, values: ["192.0.2.2"] };
  let actual = initial;
  let mode: "lost-response" | "noop" | "conflict" = "lost-response";
  const manager = new DnsManager(() => ({ name: "example.test", version: "1", provider: {
    list: async () => [mx, actual],
    apply: async (_zone, change) => {
      writes++;
      assert.deepEqual(change, request);
      if (mode === "noop") return;
      actual = { ...initial, values: mode === "lost-response" ? request.values : ["192.0.2.3"] };
      if (mode === "lost-response") throw new Error("response timed out");
    },
  } }));
  for (const [behavior, expected] of [["lost-response", "applied"], ["noop", "unknown"], ["conflict", "conflict"]] as const) {
    mode = behavior;
    actual = initial;
    const { confirmationId } = await manager.preview(1, "admin:test", request);
    assert.deepEqual(await manager.approve(1, "admin:test", confirmationId), { outcome: expected });
    assert.deepEqual((await manager.list(1))[0], mx);
  }
  assert.equal(writes, 3);
});

test("DNS preview limits precede provider reads and preserve local administrator capacity", async () => {
  const token = createApiToken({ name: "busy-token", dnsWriteConfirmed: true }).record.id;
  const other = createApiToken({ name: "another-token", dnsWriteConfirmed: true }).record.id;
  let reads = 0;
  const manager = new DnsManager(() => ({ name: "example.test", version: "1", provider: {
    list: async () => { reads++; return []; }, apply: async () => assert.fail("Request queue must never write"),
  } }));
  const change = { operation: "replace" as const, type: "A" as const, name: "www", ttl: 60, values: ["192.0.2.1"] };
  const previews = await Promise.all(Array.from({ length: 10 }, () => manager.preview(1, "token:busy", change, false, token)));
  await assert.rejects(manager.preview(1, "token:busy", change, false, token), /too many/i);
  assert.equal(reads, 10);
  await manager.preview(1, "admin:test", change);
  await manager.preview(1, "token:other", change, false, other);
  for (const preview of previews) manager.reject(1, "admin:test", preview.confirmationId);
  await assert.rejects(manager.approve(1, "admin:test", previews[0]!.confirmationId), /invalid/);
  for (let i = 0; i < 10; i++) {
    const preview = await manager.preview(1, "token:busy", change, false, token);
    manager.reject(1, "admin:test", preview.confirmationId);
  }
  await assert.rejects(manager.preview(1, "token:busy", change, false, token), /creation limit/i);
  assert.equal(reads, 22);
  revokeApiToken(other);
  assert.deepEqual(manager.pendingApprovals(), []);
});

test("a DNS write token can request a change but only the local admin can approve it", async (t) => {
  setHostingerSettings({ enabled: true, credentialId: providerCredentialId, vpsId: null, revision: getHostingerSettings().revision });
  const zone = addManagedDomain("approval.example.com");
  setDnsZone(zone.id, true);
  const admin = issueAuthToken("dns-admin");
  const writer = createApiToken({ name: "approval writer", dnsWriteConfirmed: true });
  const originalFetch = globalThis.fetch;
  let writes = 0;
  let address = "192.0.2.1";
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (!url.startsWith("https://developers.hostinger.com/")) return originalFetch(url, init);
    if (init?.method === "PUT") { writes++; address = "192.0.2.2"; return new Response(null, { status: 204 }); }
    return Response.json([{ name: "mail", type: "A", ttl: 3600, records: [{ content: address }] }]);
  });
  const call = (route: string, token: string, data?: unknown) => fetch(`${base}${route}`, {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, method: data ? "POST" : "GET", body: data ? JSON.stringify(data) : undefined,
  });
  const prefix = `/zones/${zone.id}/records`;
  const change = { operation: "replace", name: "mail", type: "A", ttl: 3600, values: ["192.0.2.2"] };
  const preview = await (await call(`${prefix}/preview`, writer.token, change)).json() as { confirmationId: string; previous?: unknown; approveAt: string };
  assert.equal(preview.previous, undefined);
  assert.equal(preview.approveAt, "/settings/domains?domainTab=dns");
  const approval = { confirmationId: preview.confirmationId };
  assert.equal((await call(`${prefix}/confirm`, writer.token, approval)).status, 401);
  assert.equal((await call(`${prefix}/reject`, writer.token, approval)).status, 401);
  assert.equal((await call("/approvals", writer.token)).status, 401);
  assert.equal(writes, 0);
  const queue = await (await call("/approvals", admin)).json() as { approvals: { confirmationId: string; change: unknown; previous: { values: string[] } }[] };
  assert.deepEqual(queue.approvals.map(({ confirmationId, change, previous }) => [confirmationId, change, previous.values]), [[preview.confirmationId, change, ["192.0.2.1"]]]);
  assert.deepEqual(await (await call(`${prefix}/confirm`, admin, approval)).json(), { outcome: "applied" });
  assert.equal((await call(`${prefix}/confirm`, admin, approval)).status, 409);
  const revokedRequest = await (await call(`${prefix}/preview`, writer.token, change)).json() as { confirmationId: string };
  revokeApiToken(writer.record.id);
  assert.equal((await call(`${prefix}/confirm`, admin, revokedRequest)).status, 409);
  assert.equal(writes, 1);
});

test("DNS HTTP permissions are independent and general project write access grants neither", async () => {
  const read = createApiToken({ name: "DNS read", dnsReadConfirmed: true }).token;
  const write = createApiToken({ name: "DNS write", dnsWriteConfirmed: true }).token;
  const ordinary = createApiToken({ name: "Project write", scope: "write" }).token;
  const zones = (token: string) => fetch(`${base}/zones`, { headers: { Authorization: `Bearer ${token}` } });
  const preview = (token: string) => fetch(`${base}/zones/1/records/preview`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: "{}" });
  assert.equal((await zones(read)).status, 200);
  assert.equal((await preview(read)).status, 401);
  assert.equal((await zones(write)).status, 401);
  assert.equal((await preview(write)).status, 400);
  assert.equal((await zones(ordinary)).status, 401);
  assert.equal((await preview(ordinary)).status, 401);
});

test("quota thresholds are persisted once per VPS and month, and failed samples retain the last observation", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T12:00:00Z") });
  setHostingerSettings({ enabled: true, credentialId: providerCredentialId, vpsId: 1234, revision: getHostingerSettings().revision });
  const start = Date.parse("2026-12-01T00:00:00Z") / 1000;
  const covered = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [start + i * 12 * 3600, i === 0 ? 45_000_000 : 0]));
  let incoming = covered;
  let fail = false;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.ok(url.startsWith("https://developers.hostinger.com/api/vps/v1/virtual-machines/1234"));
    if (fail) return new Response(null, { status: 503 });
    return url.includes("/metrics?") ? Response.json({
      incoming_traffic: { unit: "bytes", usage: incoming },
      outgoing_traffic: { unit: "bytes", usage: covered },
    }) : Response.json({ bandwidth: 100, hostname: "test-vps.example" });
  });
  const monitor = new HostingerUsageMonitor();
  incoming = { [start + 7 * 12 * 3600]: 90_000_000 };
  await monitor.refresh();
  assert.equal(getHostingerSettings().usage, null);
  assert.match(getHostingerSettings().usageError ?? "", /incomplete.*incoming/i);
  assert.deepEqual(getDatabase().prepare("SELECT threshold FROM hostinger_quota_alerts").all(), []);
  incoming = covered;
  await monitor.refresh();
  const usage = getHostingerSettings().usage;
  assert.equal(usage?.allowanceBytes, 100_000_000);
  assert.equal(usage?.incomingBytes, 45_000_000);
  assert.equal(usage?.outgoingBytes, 45_000_000);
  await new HostingerUsageMonitor().refresh();
  const alerts = getDatabase().prepare("SELECT threshold FROM hostinger_quota_alerts ORDER BY threshold").all();
  assert.deepEqual(alerts, [{ threshold: 50 }, { threshold: 75 }, { threshold: 90 }]);
  const lastGood = getHostingerSettings().usage;
  incoming = { ...covered };
  delete incoming[start + 3 * 12 * 3600];
  await monitor.refresh();
  assert.deepEqual(getHostingerSettings().usage, lastGood);
  assert.match(getHostingerSettings().usageError ?? "", /incomplete.*incoming/i);
  fail = true;
  await monitor.refresh();
  assert.deepEqual(getHostingerSettings().usage, lastGood);
  assert.match(getHostingerSettings().usageError ?? "", /503/);
  t.mock.timers.setTime(Date.parse("2027-01-01T00:00:00Z"));
  assert.equal(getHostingerSettings().currentPeriod, "2027-01");
  assert.equal(getHostingerSettings().usage, null);
  await monitor.refresh();
  assert.equal(getHostingerSettings().usage, null);
  assert.equal(getDatabase().prepare("SELECT COUNT(*) FROM hostinger_quota_alerts").pluck().get(), 3);
});
