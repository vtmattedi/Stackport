import { test } from "node:test";
import assert from "node:assert/strict";
import { buildHomeModel, homeFreshness, sampleIsStale } from "../client/src/lib/homeStatus";
import type { LocalStatusProject, LocalStatusReport } from "../client/src/api/types";

const project = (id: number, group: string | null, state: LocalStatusProject["state"]): LocalStatusProject => ({
  id, name: `Project ${id}`, group, state, containers: { total: 1, running: state === "ready" ? 1 : 0 },
  health: "none", lastCheckedAt: null, traffic: null,
});
const report = (projects: LocalStatusProject[], alerts: LocalStatusReport["alerts"] = []): LocalStatusReport => ({
  host: null, projects, actions: [], alerts, ageSeconds: 0, stale: false, observedAt: Date.parse("2026-12-01T00:01:00Z"),
});
const alert = (projectId: number | null, code: string, severity: "warning" | "critical") => ({
  id: `${code}:${projectId}`, scope: projectId === null ? "host" as const : "project" as const,
  projectId, code, severity, subject: "Subject", message: "Condition", since: "2026-12-01T00:00:00Z",
});
test("projects are counted by their state", () => {
  const m = buildHomeModel(report([
    project(1, null, "paused"), project(2, "A", "ready"), project(3, "B", "ready"),
    project(4, "Ungrouped", "not-deployed"), project(5, "A", "down"),
  ], [alert(5, "project_down", "critical")]), false);
  assert.deepEqual(m.counts, { ready: 2, starting: 0, down: 1, problem: 0, paused: 1, "not-deployed": 1, unknown: 0 });
});
test("alerts sort critical first; paused and not-deployed are not counted as runtime problems", () => {
  const m = buildHomeModel(report([project(1, "A", "ready"), project(2, "B", "paused"), project(3, null, "not-deployed")], [
    alert(1, "project_deploy_failed", "warning"), alert(null, "host_disk_low", "critical"),
  ]), false);
  assert.equal(m.alerts[0]?.severity, "critical");
  assert.equal(m.counts.down + m.counts.problem, 0);
});
test("stale or Docker-unavailable snapshots cannot claim projects are ready", () => {
  const r = report([project(1, "A", "ready"), project(2, null, "down")]);
  assert.equal(buildHomeModel(r, true).counts.unknown, 2);
  const unavailable = buildHomeModel({ ...r, alerts: [alert(null, "host_docker_down", "critical")] }, false);
  assert.equal(unavailable.counts.ready, 0);
  assert.equal(unavailable.counts.unknown, 2);
});
test("host sample age distinguishes zero measurements from absent or stale samples", () => {
  const now = Date.parse("2026-12-01T00:01:00Z");
  assert.equal(sampleIsStale(null, now), true);
  assert.equal(sampleIsStale("invalid", now), true);
  assert.equal(sampleIsStale("2026-12-01T00:00:50Z", Number.NaN), true);
  assert.equal(sampleIsStale("2026-12-01T00:00:50Z", now), false);
  assert.equal(sampleIsStale("2026-11-30T23:59:00Z", now), true);
});

test("host-only incident counts as attention and preserves explicitly paused projects", () => {
  const m = buildHomeModel(report([project(1, "A", "ready"), project(2, null, "paused")], [alert(null, "host_docker_down", "critical")]), false);
  assert.equal(m.alerts.length, 1);
  assert.equal(m.counts.unknown, 1);
  assert.equal(m.counts.paused, 1);
  assert.equal(m.dockerUnavailable, true);
});
test("a problem without an alert yet is explained, without a made-up time; real alerts are not duplicated", () => {
  const p = { ...project(1, "A", "problem"), health: "failing" as const, reason: "the last health check failed; checking again" };
  const m = buildHomeModel(report([p, project(2, "B", "down")], [alert(2, "project_down", "critical")]), false);
  assert.equal(m.alerts.length, 2);
  assert.equal(m.alerts[0]?.code, "project_down");
  assert.equal(m.alerts[1]!.message, "The last health check failed; checking again.");
  assert.equal(m.alerts[1]!.since, null);
  assert.equal(buildHomeModel(report([p]), true).alerts.length, 0);
});
test("a report that is old but recent shows the last known states", () => {
  const r = report([project(1, "A", "ready"), project(2, "B", "starting")]);
  assert.deepEqual([buildHomeModel(r, true, true).counts.ready, buildHomeModel(r, true, true).counts.starting], [1, 1]);
  assert.equal(buildHomeModel(r, true, true).uncertain, true);
  assert.equal(buildHomeModel({ ...r, alerts: [alert(null, "host_docker_down", "critical")] }, true, true).counts.unknown, 2);
});
test("explicit failed collection, elapsed refresh age, and browser clock skew are distinguished", () => {
  const r = report([]);
  const host = { cpuPercent: 0, memPercent: 0, memUsedMb: 0, memTotalMb: 1, load1: 0, diskUsedPct: 0, netRxBps: null, netTxBps: null, sampledAt: new Date(r.observedAt - 1000).toISOString() };
  r.host = host;
  const browserTime = r.observedAt + 3600_000;
  assert.deepEqual(homeFreshness(r, browserTime, browserTime, false), { age: 0, stale: false, hostStale: false });
  assert.equal(homeFreshness({ ...r, stale: true }, browserTime, browserTime, false).stale, true);
  assert.equal(homeFreshness(r, browserTime, browserTime + 31_000, false).stale, true);
  assert.equal(homeFreshness(r, browserTime, browserTime, true).stale, true);
  const staleHost = { ...r, host: { ...host, sampledAt: new Date(r.observedAt - 61_000).toISOString() } };
  assert.equal(homeFreshness(staleHost, browserTime, browserTime, false).hostStale, true);
  assert.equal(homeFreshness(staleHost, browserTime, browserTime, false).stale, false);
});
