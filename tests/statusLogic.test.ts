import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { evaluateAlerts, type AlertInput } from "../src/modules/status/alerts";
import { containerRowsFrom, nginxRunningFrom } from "../src/modules/status/collect";
import { deriveProjectState, healthOf, containerCounts, type ContainerFacts, type ProjectFacts, type RouteFacts, type Surroundings } from "../src/modules/status/projectState";
import { probeTargets, ProxyWatcher, type Target } from "../src/modules/status/proxyWatch";
import { cameUpLately, RestartWatcher } from "../src/modules/status/restarts";
import { normalizeHost, percentile, summarizeRequests, type LoggedRequest } from "../src/modules/status/requestStats";
import { scopeSnapshot } from "../src/modules/status/scope";
import { clean, finite, type ProjectStatus, type StatusSnapshot } from "../src/modules/status/types";
import { HEALTH_CHECK_USER_AGENT } from "../src/modules/deployments/health";
import { StatusHub, type SectionUpdate } from "../src/modules/status/hub";
import type { CollectedState } from "../src/modules/status/collect";

// ---- project state: the one decision the web UI and the stream share

const box = (over: Partial<ContainerFacts> = {}): ContainerFacts => ({ state: "running", healthCheckIgnored: false, service: "web", health: null, restarts: null, ...over });
const running = box();
const exited = box({ state: "exited", service: "db" });
const helperExited = box({ state: "exited", healthCheckIgnored: true, service: "migrate" });
const loop = { count: 4, minutes: 5 };
const passing: ProjectFacts = { paused: false, lastStatus: "up", healthFailures: 0, checked: true };
const unchecked: ProjectFacts = { ...passing, lastStatus: "unknown", checked: false };
const failedOnce: ProjectFacts = { ...passing, lastStatus: "down", healthFailures: 1 };
const failedTwice: ProjectFacts = { ...failedOnce, healthFailures: 2 };
const calm: Surroundings = { dockerAvailable: true, action: null, settling: false, routes: null };
const reached: RouteFacts = { service: "web", port: 3000, failure: null };
const refused: RouteFacts = { ...reached, failure: "connection refused" };

const CASES: [string, ProjectFacts, ContainerFacts[] | null, Partial<Surroundings>, string, RegExp | null][] = [
  ["paused wins over everything", { ...failedTwice, paused: true }, [exited], {}, "paused", null],
  ["no stack at all", passing, null, {}, "not-deployed", null],
  ["only an ignored helper", passing, [helperExited], {}, "not-deployed", null],
  ["everything runs and the check passes", passing, [running], { routes: [reached] }, "ready", null],
  ["no health check", unchecked, [running], {}, "ready", null],
  ["a stopped helper does not count", passing, [running, helperExited], {}, "ready", null],
  ["a counted container is stopped", passing, [running, exited], {}, "down", /^db is stopped$/],
  ["all of several are stopped", passing, [exited, box({ state: "exited" })], {}, "down", /^all its containers are stopped$/],
  ["stopped while a deploy replaces it", passing, [exited], { action: "deploy" }, "starting", /deploy/],
  ["stopped for a backup's copy", passing, [exited], { action: "backup" }, "starting", /backup/],
  ["the check has not run yet", { ...passing, lastStatus: "unknown" }, [running], {}, "starting", /first health check/],
  ["one failed check", failedOnce, [running], {}, "problem", /checking again/],
  ["two failed checks in a row", failedTwice, [running], {}, "down", /failed twice in a row/],
  ["a failed check right after a deploy", failedOnce, [running], { settling: true }, "starting", /health check/],
  ["it was down, and a deploy just replaced it", failedTwice, [running], { settling: true }, "starting", /health check to pass/],
  ["a crash loop between two crashes", passing, [box({ restarts: loop })], {}, "problem", /^web restarted 4 times in 5 minutes$/],
  ["a crash loop is not excused by a fresh deploy", passing, [box({ restarts: loop })], { settling: true }, "problem", /restarted/],
  ["a crash loop that answers nothing", passing, [box({ restarts: loop })], { routes: [refused], settling: true }, "down", /restarted/],
  ["Docker restarting it now", passing, [box({ state: "restarting" })], {}, "problem", /^web is restarting$/],
  ["Docker's own check fails", unchecked, [box({ health: "unhealthy" })], {}, "problem", /^Docker reports web as unhealthy$/],
  ["Docker's own check has not finished", unchecked, [box({ health: "starting" })], {}, "starting", /Docker's health check of web/],
  ["the proxy reaches nothing", passing, [running], { routes: [refused] }, "down", /^the proxy can't reach web \(connection refused, port 3000\)$/],
  ["the proxy misses one of two", passing, [running], { routes: [reached, { ...refused, service: "api" }] }, "problem", /can't reach api/],
  ["the proxy reaches nothing yet", unchecked, [running], { routes: [refused], settling: true }, "starting", /accept connections/],
  ["a deploy builds while the old version answers", passing, [running], { action: "deploy", routes: [reached] }, "ready", null],
  ["Docker unavailable, last check up", passing, null, { dockerAvailable: false }, "ready", null],
  ["Docker unavailable, down by its checks", failedTwice, null, { dockerAvailable: false }, "down", /twice/],
  ["Docker unavailable, never checked", unchecked, null, { dockerAvailable: false }, "not-deployed", null],
];

for (const [name, project, containers, around, state, reason] of CASES) {
  test(`project state: ${name}`, () => {
    const derived = deriveProjectState(project, containers, { ...calm, ...around });
    assert.equal(derived.state, state);
    if (reason) assert.match(derived.reason ?? "", reason); else assert.equal(derived.reason, null);
  });
}

test("health and container counts", () => {
  assert.equal(healthOf(passing), "ok");
  assert.equal(healthOf(failedOnce), "failing");
  assert.equal(healthOf({ ...passing, lastStatus: "unknown" }), "unknown");
  assert.equal(healthOf({ ...unchecked, lastStatus: "up" }), "none", "a result left from a check that was removed says nothing");
  assert.equal(healthOf(unchecked, [box({ health: "healthy" })]), "ok");
  assert.equal(healthOf(unchecked, [running, box({ health: "healthy", service: "db" })]), "none", "a healthy database says nothing about the app");
  assert.deepEqual(containerCounts([running, exited, helperExited]), { running: 1, total: 2 });
  assert.deepEqual(containerCounts(null), { running: 0, total: 0 });
});

test("docker ps gives each container's service and Docker's own health", () => {
  const line = (Status: string): string => JSON.stringify({ ID: "abcdef123456", Names: "1-shop-web-1", State: "running", Status, Labels: "com.docker.compose.project=1-shop,com.docker.compose.service=web" });
  const health = (status: string) => containerRowsFrom({ ok: true, stdout: line(status) })![0]!.health;
  assert.deepEqual(["Up 2 days", "Up 2 days (healthy)", "Up 2 days (unhealthy)", "Up 3 seconds (health: starting)"].map(health), [null, "healthy", "unhealthy", "starting"]);
  assert.equal(containerRowsFrom({ ok: true, stdout: line("Up 2 days") })![0]!.service, "web");
});

// ---- restart loops

test("only containers that came up lately are asked about", () => {
  const at = (status: string, state = "running") => cameUpLately({ id: "a", state, status });
  assert.deepEqual(["Up Less than a second", "Up 12 seconds", "Up About a minute", "Up 9 minutes (healthy)"].map((status) => at(status)), [true, true, true, true]);
  assert.deepEqual(["Up 11 minutes", "Up About an hour", "Up 3 days"].map((status) => at(status)), [false, false, false]);
  assert.equal(at("Restarting (1) 3 seconds ago", "restarting"), true);
  assert.equal(at("Exited (1) 3 seconds ago", "exited"), false);
});

test("three restarts within ten minutes are a loop, and old ones are not counted", async () => {
  const id = "a".repeat(12);
  const minute = 60_000;
  let count = 40;
  let created = NOW - 60 * minute;
  const asked: string[][] = [];
  const watcher = new RestartWatcher(async (ids) => { asked.push(ids); return `${"a".repeat(64)} ${count} ${new Date(created).toISOString()}\n`; });
  const look = async (at: number, status = "Up 3 seconds") => (await watcher.loops([{ id, state: "running", status }], at)).get(id);
  assert.equal(await look(NOW), undefined, "forty restarts of an old container may be last month's");
  count = 42; assert.equal(await look(NOW + minute), undefined);
  count = 44; assert.deepEqual(await look(NOW + 5 * minute), { count: 4, minutes: 5 });
  assert.equal(await look(NOW + 16 * minute), undefined, "it has been quiet since");
  count = 0; assert.equal(await look(NOW + 17 * minute), undefined, "started again by hand");
  const before = asked.length;
  await look(NOW + 18 * minute, "Up 2 hours");
  assert.equal(asked.length, before, "a container that has been up for long costs no command");
  created = NOW + 19 * minute; count = 3;
  assert.deepEqual(await look(NOW + 20 * minute), { count: 3, minutes: 1 }, "a new container's restarts are all recent");
});

// ---- the proxy's view

const targets: Target[] = [{ instanceId: 1, service: "web", port: 3000, alias: "sp1-web" }, { instanceId: 2, service: "api", port: 8080, alias: "sp2-api" }];

test("every route is tried in one command, with names as arguments", async () => {
  const calls: string[][] = [];
  const outcomes = await probeTargets(targets, async (args) => { calls.push(args); return { code: 0, stdout: "1 11\n0 0\n", stderr: "" }; });
  assert.deepEqual(outcomes?.map(({ failure }) => failure), [null, "connection-refused"]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]!.slice(-6), ["0", "sp1-web", "3000", "1", "sp2-api", "8080"]);
  assert.ok(!calls[0]![4]!.includes("sp1-web"));
  assert.equal(await probeTargets(targets, async () => ({ code: 1, stdout: "", stderr: "is not running" })), null);
  assert.equal(await probeTargets(targets, async () => ({ code: 0, stdout: "0 0\n", stderr: "" })), null, "a missing answer is not a failure");
});

test("the proxy script tells the routes apart in a real shell", { skip: process.platform === "win32" }, async (t) => {
  // Stand-ins for the two commands the script uses inside the Nginx container.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "proxy-script-"));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  fs.writeFileSync(path.join(bin, "nslookup"), '#!/bin/sh\ncase "$1" in *gone*) exit 1;; esac\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "nc"), '#!/bin/sh\nfor a; do last=$a; done\n[ "$last" = 3000 ] && exit 0\n[ "$last" = 99 ] && sleep 3\nexit 1\n', { mode: 0o755 });
  const at = (alias: string, port: number): Target => ({ instanceId: 1, service: alias, port, alias });
  const started = Date.now();
  const outcomes = await probeTargets([at("web", 3000), at("gone", 3000), at("web", 1), at("slow; echo 0 0", 99), at("slow", 99)], (args) => new Promise((resolve) => {
    execFile("sh", args.slice(3), { env: { ...process.env, PATH: `${bin}:${process.env["PATH"]}` } }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
  }));
  assert.deepEqual(outcomes?.map(({ failure }) => failure), [null, "name-does-not-resolve", "connection-refused", "timed-out", "timed-out"]);
  assert.ok(Date.now() - started < 5_500, "the routes are tried at the same time");
});

test("a route counts as unreachable once a second look agrees, and a failed look claims nothing", async () => {
  let stdout = "0 0\n1 11\n";
  let code = 0;
  const watcher = new ProxyWatcher(async () => ({ code, stdout, stderr: "" }), () => targets);
  watcher.watch(new Set([1, 2]));
  await watcher.look();
  assert.deepEqual(watcher.routes(2), [{ service: "api", port: 8080, failure: null }]);
  await watcher.look();
  assert.deepEqual(watcher.routes(2), [{ service: "api", port: 8080, failure: "connection refused" }]);
  assert.deepEqual(watcher.routes(1), [{ service: "web", port: 3000, failure: null }]);
  code = 1; await watcher.look();
  assert.equal(watcher.routes(2), null);
  code = 0; stdout = "0 0\n1 0\n"; watcher.watch(new Set([1])); await watcher.look();
  assert.equal(watcher.routes(2), null, "a project whose containers do not run is not looked at");
});

// ---- request statistics

const NOW = Date.parse("2026-11-12T12:00:00Z");
const req = (over: Partial<LoggedRequest> = {}): LoggedRequest => ({ date: new Date(NOW - 30_000), status: 200, host: "shop.example.com", requestTimeMs: 100, ua: "curl/8", ...over });
const owners = new Map([["shop.example.com", 1], ["blog.example.com", 2]]);

test("percentile is nearest-rank and null for nothing", () => {
  assert.equal(percentile([], 95), null);
  assert.equal(percentile([5], 95), 5);
  assert.equal(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 95), 95);
  assert.equal(percentile([300, 100, 200], 50), 200);
});

test("hosts are compared in lower case and without a port", () => {
  assert.equal(normalizeHost("Shop.Example.COM:443"), "shop.example.com");
});

test("requests are counted per project, 5xx and p95 from the window only", () => {
  const lines = [
    req(), req({ status: 502, requestTimeMs: 4000 }), req({ status: 404 }), req({ status: 200, requestTimeMs: 300 }),
    req({ host: "BLOG.example.com:443", status: 500, requestTimeMs: null }),
    req({ date: new Date(NOW - 6 * 60_000), status: 500 }), // older than the window
    req({ date: new Date(NOW + 10 * 60_000), status: 500 }), // from the future: a clock that is wrong is not evidence
  ];
  const stats = summarizeRequests(lines, owners, NOW);
  assert.deepEqual(stats.get(1), { windowS: 300, requests: 4, serverErrors: 1, errorRatePct: 25, p95Ms: 4000 });
  assert.deepEqual(stats.get(2), { windowS: 300, requests: 1, serverErrors: 1, errorRatePct: 100, p95Ms: null });
});

test("Stackport's own health checks, unowned hosts and lines without a host are left out", () => {
  const stats = summarizeRequests([
    req({ ua: HEALTH_CHECK_USER_AGENT, status: 500 }), req({ host: "scanner.invalid" }), req({ host: null }), req({ date: null }),
  ], owners, NOW);
  assert.equal(stats.size, 0);
});

// ---- alerts: something is wrong with X, now

const traffic = (over: Partial<NonNullable<ProjectStatus["traffic"]>> = {}): ProjectStatus["traffic"] => ({ windowS: 300, requests: 100, serverErrors: 0, errorRatePct: 0, p95Ms: 100, ...over });
const project = (over: Partial<AlertInput["projects"][number]> = {}): AlertInput["projects"][number] => ({
  id: 1, name: "shop", group: null, state: "ready", reason: null, containers: { running: 2, total: 2 }, health: "ok", lastCheckedAt: null, traffic: traffic(), latestDeployFailedAt: null, ...over,
});
const healthyHost: AlertInput["host"] = { dockerAvailable: true, nginxRunning: true, disk: { state: "normal", freePct: 50 } };
const alertsFor = (projects: AlertInput["projects"], host = healthyHost) => evaluateAlerts({ now: NOW, projects, host });
const codes = (alerts: { code: string }[]): string[] => alerts.map((a) => a.code).sort();

test("a healthy system has no alerts", () => {
  assert.deepEqual(alertsFor([project()]), []);
});

test("a down project and a failing health check are critical, and carry a stable id", () => {
  const down = alertsFor([project({ state: "down", containers: { running: 1, total: 2 } })]);
  assert.deepEqual(down.map((a) => [a.code, a.severity, a.id]), [["project_down", "critical", "project_down:1"]]);
  assert.match(down[0]!.message, /1 of 2 containers/);
  const failing = alertsFor([project({ state: "down", health: "failing", reason: "the health check failed twice in a row" })]);
  assert.deepEqual(failing.map((a) => [a.code, a.severity, a.message]), [["project_unhealthy", "critical", "shop is down: the health check failed twice in a row."]]);
  const unstable = alertsFor([project({ state: "problem", reason: "web restarted 4 times in 5 minutes" })]);
  assert.deepEqual(unstable.map((a) => [a.code, a.severity, a.message]), [["project_unhealthy", "warning", "shop is unstable: web restarted 4 times in 5 minutes."]]);
  assert.deepEqual(alertsFor([project({ state: "problem", health: "failing", unconfirmed: true })]), [], "one failed check waits for the second");
  assert.deepEqual(alertsFor([project({ state: "starting", health: "unknown" })]), [], "a project that is starting has not failed");
});

test("paused and not-deployed projects raise nothing", () => {
  assert.deepEqual(alertsFor([project({ state: "paused", traffic: traffic({ errorRatePct: 90 }) }), project({ id: 2, state: "not-deployed" })]), []);
});

test("a deploy that failed in the last day is flagged, an older one is not", () => {
  const recent = new Date(NOW - 3_600_000).toISOString();
  const old = new Date(NOW - 3 * 86_400_000).toISOString();
  assert.deepEqual(codes(alertsFor([project({ latestDeployFailedAt: recent })])), ["project_deploy_failed"]);
  assert.deepEqual(alertsFor([project({ latestDeployFailedAt: old })]), []);
});

test("error rate and p95 have warning and critical levels, and need enough requests", () => {
  const warn = alertsFor([project({ traffic: traffic({ errorRatePct: 1.5, serverErrors: 2, p95Ms: 2500 }) })]);
  assert.deepEqual(warn.map((a) => [a.code, a.severity, a.value, a.unit]).sort(), [["project_error_rate", "warning", 1.5, "%"], ["project_latency", "warning", 2500, "ms"]]);
  const crit = alertsFor([project({ traffic: traffic({ errorRatePct: 7, p95Ms: 9000 }) })]);
  assert.deepEqual(crit.map((a) => a.severity), ["critical", "critical"]);
  assert.deepEqual(alertsFor([project({ traffic: traffic({ requests: 5, serverErrors: 5, errorRatePct: 100, p95Ms: 9000 }) })]), [], "five requests prove nothing");
  assert.deepEqual(alertsFor([project({ traffic: null })]), []);
});

test("host conditions: Docker down, Nginx down, disk", () => {
  assert.deepEqual(codes(alertsFor([], { ...healthyHost, dockerAvailable: false, nginxRunning: null })), ["host_docker_down"]);
  assert.deepEqual(codes(alertsFor([], { ...healthyHost, nginxRunning: false })), ["host_nginx_down"]);
  const disk = alertsFor([], { ...healthyHost, disk: { state: "critical", freePct: 3.456 } });
  assert.deepEqual(disk.map((a) => [a.code, a.severity, a.value]), [["host_disk_low", "critical", 3.5]]);
  assert.deepEqual(alertsFor([], { ...healthyHost, disk: { state: "unknown", freePct: null } }), []);
});

// ---- what a token may see

const snapshot: StatusSnapshot = {
  host: { cpuPercent: 1, memPercent: 1, memUsedMb: 1, memTotalMb: 2, load1: 0, diskUsedPct: 1, netRxBps: 0, netTxBps: 0, sampledAt: "x" },
  projects: [
    { id: 1, name: "shop", group: "production", state: "ready", reason: null, containers: { running: 1, total: 1 }, health: "ok", lastCheckedAt: null, traffic: null },
    { id: 2, name: "shop-staging", group: "staging", state: "down", reason: null, containers: { running: 0, total: 1 }, health: "failing", lastCheckedAt: null, traffic: null },
  ],
  actions: [
    { id: "a", kind: "deploy", projectId: 1, projectName: "shop", startedAt: "x", phase: null, percent: 10, etaSeconds: null, basis: "time" },
    { id: "b", kind: "deploy", projectId: 2, projectName: "shop-staging", startedAt: "x", phase: null, percent: null, etaSeconds: null, basis: null },
    { id: "c", kind: "nginx-apply", projectId: null, projectName: null, startedAt: "x", phase: null, percent: null, etaSeconds: null, basis: null },
  ],
  alerts: [
    { id: "project_down:2", severity: "critical", code: "project_down", scope: "project", projectId: 2, subject: "shop-staging", message: "m", since: "x", value: null, unit: null },
    { id: "host_nginx_down:host", severity: "critical", code: "host_nginx_down", scope: "host", projectId: null, subject: "Nginx", message: "m", since: "x", value: null, unit: null },
  ],
};

const groupsOf = (s: StatusSnapshot): Map<number, string | null> => new Map(s.projects.map((p) => [p.id, p.group]));

test("a token with no group sees everything", () => {
  assert.equal(scopeSnapshot(snapshot, { group: null }, groupsOf(snapshot)), snapshot);
});

test("a token limited to a group sees only that group, and no host data", () => {
  const scoped = scopeSnapshot(snapshot, { group: "staging" }, groupsOf(snapshot));
  assert.equal(scoped.host, null);
  assert.deepEqual(scoped.projects.map((p) => p.id), [2]);
  assert.deepEqual(scoped.actions.map((a) => a.id), ["b"], "not production's action, not the host's");
  assert.deepEqual(scoped.alerts.map((a) => a.id), ["project_down:2"], "not the host's alert");
  const none = scopeSnapshot(snapshot, { group: "nonexistent" }, groupsOf(snapshot));
  assert.deepEqual([none.host, none.projects, none.actions, none.alerts], [null, [], [], []]);
});

// ---- text from people

test("clean strips control characters and cuts long names", () => {
  assert.equal(clean("shop\u0000\u001b[31m\nred x"), "shop [31m red x");
  assert.equal(clean("a".repeat(200), 10), "aaaaaaaaa…");
  assert.equal(finite(Number.NaN), null);
  assert.equal(finite(1.2345, 2), 1.23);
});

// ---- the hub: what is sent, when

const emptySnapshot = (): StatusSnapshot => ({ host: null, projects: [], actions: [], alerts: [] });
const downCondition = { id: "project_down:1", severity: "critical" as const, code: "project_down" as const, scope: "project" as const, projectId: 1, subject: "shop", message: "m", value: null, unit: null };

test("the hub sends each section once, then only the sections that changed, and keeps an alert's since while it holds", async () => {
  let state: CollectedState = { snapshot: emptySnapshot(), conditions: [], groups: new Map() };
  const hub = new StatusHub(async () => state);
  const seen: SectionUpdate[] = [];
  const unsubscribe = hub.subscribe((update) => seen.push(update));

  await hub.refresh();
  assert.deepEqual(seen.map((u) => u.section).sort(), ["actions", "alerts", "host", "projects"], "the first look says everything");

  seen.length = 0;
  await hub.refresh();
  assert.deepEqual(seen, [], "nothing changed, nothing is said");

  state = { snapshot: emptySnapshot(), conditions: [downCondition], groups: new Map() };
  await hub.refresh();
  assert.deepEqual((seen as SectionUpdate[]).map((u) => u.section), ["alerts"]);
  const since = ((seen as SectionUpdate[])[0]!.data as { since: string }[])[0]!.since;

  seen.length = 0;
  await new Promise((resolve) => setTimeout(resolve, 5));
  await hub.refresh();
  assert.deepEqual(seen, [], "the same condition again, with the same since, is not news");
  assert.equal((hub.peek()!.alerts[0])!.since, since);

  state = { snapshot: emptySnapshot(), conditions: [], groups: new Map() };
  await hub.refresh();
  assert.deepEqual(((seen as SectionUpdate[])[0]!.data as unknown[]).length, 0, "cleared");
  state = { snapshot: emptySnapshot(), conditions: [downCondition], groups: new Map() };
  await new Promise((resolve) => setTimeout(resolve, 5));
  await hub.refresh();
  assert.notEqual(hub.peek()!.alerts[0]!.since, since, "a condition that came back is a new one");
  unsubscribe();
});

test("the hub watches only while somebody listens, and a failing collection keeps the last good state", async () => {
  let calls = 0;
  let fail = false;
  const hub = new StatusHub(async () => { calls += 1; if (fail) throw new Error("docker is down"); return { snapshot: emptySnapshot(), conditions: [], groups: new Map() }; });
  assert.equal(hub.peek(), null);
  const unsubscribe = hub.subscribe(() => undefined);
  await hub.current();
  assert.equal(calls, 1);
  fail = true;
  await hub.refresh();
  assert.ok(hub.peek(), "the last good state is kept");
  unsubscribe();
  assert.equal(hub.peek(), null, "the last listener leaving drops it");
});

// ---- found in review

test("a group is matched as stored, not as cut for the wire: a long name still works, and two names that clean to the same text stay apart", () => {
  const long = "g".repeat(90);
  const cut = clean(long);
  const snap: StatusSnapshot = {
    host: null,
    projects: [
      { id: 1, name: "long", group: cut, state: "ready", reason: null, containers: { running: 1, total: 1 }, health: "ok", lastCheckedAt: null, traffic: null },
      { id: 2, name: "spaced", group: "Team A", state: "ready", reason: null, containers: { running: 1, total: 1 }, health: "ok", lastCheckedAt: null, traffic: null },
    ],
    actions: [], alerts: [],
  };
  const stored = new Map<number, string | null>([[1, long], [2, "Team  A"]]);
  assert.deepEqual(scopeSnapshot(snap, { group: long }, stored).projects.map((p) => p.id), [1], "the stored 90-character name matches although the wire shows 80");
  assert.deepEqual(scopeSnapshot(snap, { group: cut }, stored).projects, [], "the cut name is a different group");
  assert.deepEqual(scopeSnapshot(snap, { group: "Team  A" }, stored).projects.map((p) => p.id), [2]);
  assert.deepEqual(scopeSnapshot(snap, { group: "Team A" }, stored).projects, [], "same text once cleaned, but not the same group");
});

test("with Docker out of reach a project is not said to have 0 of 0 containers running", () => {
  const alerts = evaluateAlerts({
    now: NOW,
    projects: [project({ state: "down", reason: null, containers: { running: 0, total: 0 } })],
    host: { dockerAvailable: false, nginxRunning: null, disk: { state: "normal", freePct: 50 } },
  });
  const forProject = alerts.filter((a) => a.scope === "project");
  assert.deepEqual(forProject.map((a) => a.code), ["project_unhealthy"], "it is the health check that said so");
  assert.doesNotMatch(forProject[0]!.message, /0 of 0/);
  assert.match(forProject[0]!.message, /Docker container state could not be read/);
  assert.ok(alerts.some((a) => a.code === "host_docker_down"));
});

test("Nginx is not running only when Docker says the container is missing or stopped; a failed check is unknown", () => {
  assert.equal(nginxRunningFrom({ ok: true, stdout: "true\n", stderr: "" }), true);
  assert.equal(nginxRunningFrom({ ok: true, stdout: "false\n", stderr: "" }), false);
  assert.equal(nginxRunningFrom({ ok: false, stdout: "", stderr: "Error: No such object: stackport-nginx" }), false);
  assert.equal(nginxRunningFrom({ ok: false, stdout: "", stderr: "Error response from daemon: No such container: stackport-nginx" }), false);
  assert.equal(nginxRunningFrom({ ok: false, stdout: "", stderr: "" }), null, "a timeout says nothing");
  assert.equal(nginxRunningFrom({ ok: false, stdout: "", stderr: "Cannot connect to the Docker daemon" }), null);
});

test("the hub does not report an empty system when it could not look: current() fails and there is no data age", async () => {
  const hub = new StatusHub(async () => { throw new Error("database is busy"); });
  const unsubscribe = hub.subscribe(() => undefined);
  await assert.rejects(hub.current(), /could not be collected/);
  assert.equal(hub.peek(), null);
  assert.equal(hub.ageSeconds(), null);
  unsubscribe();
});

test("the data age grows while the collector fails, and the last good state is kept", async () => {
  let fail = false;
  const hub = new StatusHub(async () => { if (fail) throw new Error("down"); return { snapshot: emptySnapshot(), conditions: [], groups: new Map() }; });
  const unsubscribe = hub.subscribe(() => undefined);
  await hub.current();
  assert.equal(hub.ageSeconds(), 0);
  fail = true;
  await new Promise((resolve) => setTimeout(resolve, 1100));
  await hub.refresh();
  assert.ok((hub.ageSeconds() ?? 0) >= 1, "older, not refreshed");
  assert.ok(hub.peek(), "still the last good state");
  unsubscribe();
});

test("a listener that throws does not stop the other listeners or the sections after it", async () => {
  const hub = new StatusHub(async () => ({ snapshot: emptySnapshot(), conditions: [downCondition], groups: new Map() }));
  const heard: string[] = [];
  const unsubscribeBad = hub.subscribe(() => { throw new Error("a broken connection"); });
  const unsubscribeGood = hub.subscribe((update) => heard.push(update.section));
  await hub.refresh();
  assert.deepEqual(heard.sort(), ["actions", "alerts", "host", "projects"], "every section still reached the healthy listener, alerts last of all");
  unsubscribeBad();
  unsubscribeGood();
});

test("a collection that never finishes is given up on, and the next one is not blocked behind it", async () => {
  let calls = 0;
  const hub = new StatusHub(() => { calls += 1; return calls === 1 ? new Promise<CollectedState>(() => undefined) : Promise.resolve({ snapshot: emptySnapshot(), conditions: [], groups: new Map() }); }, 30);
  const unsubscribe = hub.subscribe(() => undefined);
  await hub.refresh();
  assert.equal(hub.peek(), null, "nothing was collected");
  await hub.refresh();
  assert.ok(hub.peek(), "the next collection ran");
  assert.equal(calls, 2);
  unsubscribe();
});

test("the background collector keeps local status after the last stream listener leaves", async () => {
  const state = { snapshot: emptySnapshot(), conditions: [], groups: new Map<number, string | null>() };
  const hub = new StatusHub(async () => state);
  try {
    hub.start();
    const unsubscribe = hub.subscribe(() => undefined);
    await hub.refresh();
    unsubscribe();
    assert.ok(hub.hasFreshSnapshot());
    assert.deepEqual(await hub.current(), state.snapshot);
  } finally { hub.stop(); }
});

test("a failed first deployment is visible without treating all undeployed projects as failed", () => {
  const recent = new Date(NOW - 1000).toISOString();
  assert.deepEqual(codes(alertsFor([project({ state: "not-deployed", latestDeployFailedAt: recent })])), ["project_deploy_failed"]);
  assert.deepEqual(codes(alertsFor([project({ state: "paused", latestDeployFailedAt: recent })])), []);
});
test("a failed or partial container listing is never an empty successful inventory", () => {
  assert.deepEqual(containerRowsFrom({ ok: true, stdout: "" }), []);
  assert.equal(containerRowsFrom({ ok: false, stdout: "" }), null);
  const row = JSON.stringify({ Names: "1-app-web-1", State: "running", Labels: "com.docker.compose.project=1-app" });
  assert.equal(containerRowsFrom({ ok: true, stdout: row })?.[0]?.composeProject, "1-app");
  assert.equal(containerRowsFrom({ ok: true, stdout: row + "\nmalformed" }), null);
  assert.equal(containerRowsFrom({ ok: true, stdout: "null" }), null);
  assert.equal(containerRowsFrom({ ok: true, stdout: "{}" }), null);
});
test("a failed refresh invalidates freshness immediately even with recent cached data", async () => {
  let fail = false;
  const hub = new StatusHub(async () => {
    if (fail) throw new Error("unavailable");
    return { snapshot: emptySnapshot(), conditions: [], groups: new Map() };
  });
  await hub.current();
  assert.equal(hub.hasFreshSnapshot(), true);
  fail = true;
  await hub.refresh();
  assert.ok(hub.peek());
  assert.equal(hub.hasFreshSnapshot(), false);
  fail = false;
  await hub.current();
  assert.equal(hub.hasFreshSnapshot(), true);
  hub.stop();
  assert.equal(hub.hasFreshSnapshot(), false);
});

test("something that happened is collected at once, and again when it happened during a collection", async () => {
  let calls = 0;
  let release: (() => void) | null = null;
  const hub = new StatusHub(async () => { calls += 1; if (calls === 1) await new Promise<void>((resolve) => { release = resolve; }); return { snapshot: emptySnapshot(), conditions: [], groups: new Map() }; });
  hub.refreshSoon();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(calls, 0, "nobody is listening");
  const stop = hub.subscribe(() => undefined);
  const first = hub.refresh();
  hub.refreshSoon(); hub.refreshSoon();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(calls, 1);
  release!(); await first;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(calls, 2, "the running one may have looked before it happened");
  stop();
});
