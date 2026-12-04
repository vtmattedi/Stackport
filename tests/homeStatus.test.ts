import { test } from "node:test";
import assert from "node:assert/strict";
import { buildHomeModel, sampleIsStale } from "../client/src/lib/homeStatus";
import type { LocalStatusProject, LocalStatusReport } from "../client/src/api/types";
import { matchRule } from "../src/modules/peers/gateway";

const project = (id: number, group: string | null, state: LocalStatusProject["state"]): LocalStatusProject => ({
  id, name: `Project ${id}`, group, state, containers: { total: 1, running: state === "ready" ? 1 : 0 },
  health: "none", lastCheckedAt: null, traffic: null,
});
const report = (projects: LocalStatusProject[], alerts: LocalStatusReport["alerts"] = []): LocalStatusReport => ({
  host: null, projects, actions: [], alerts, ageSeconds: 0,
});
const alert = (projectId: number | null, code: string, severity: "warning" | "critical") => ({
  id: `${code}:${projectId}`, scope: projectId === null ? "host" as const : "project" as const,
  projectId, code, severity, subject: "Subject", message: "Condition", since: "2026-12-01T00:00:00Z",
});
test("Home groups exact names and puts problematic groups and projects first", () => {
  const prefix = "x".repeat(80);
  const m = buildHomeModel(report([
    project(1, null, "paused"), project(2, prefix + "a", "ready"), project(3, prefix + "b", "ready"),
    project(4, "Ungrouped", "not-deployed"), project(5, prefix + "a", "down"),
  ], [alert(5, "project_down", "critical")]), false);
  assert.equal(m.groups.length, 4);
  assert.equal(m.groups[0]?.name, prefix + "a");
  assert.deepEqual(m.groups[0]?.projects.map(p => p.id), [5, 2]);
  assert.deepEqual(m.counts, { ready: 2, down: 1, problem: 0, paused: 1, "not-deployed": 1, unknown: 0 });
});
test("alerts sort critical first; paused and not-deployed are not counted as runtime problems", () => {
  const m = buildHomeModel(report([project(1, "A", "ready"), project(2, "B", "paused"), project(3, null, "not-deployed")], [
    alert(1, "project_deploy_failed", "warning"), alert(null, "host_disk_low", "critical"),
  ]), false);
  assert.equal(m.alerts[0]?.severity, "critical");
  assert.equal(m.groups[0]?.name, "A");
  assert.equal(m.groups[0]?.alerts, 1);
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
  assert.equal(sampleIsStale("2026-12-01T00:00:50Z", now), false);
  assert.equal(sampleIsStale("2026-11-30T23:59:00Z", now), true);
});
test("local Home status is not part of the peer proxy allow-list", () => {
  assert.equal(matchRule("GET", "/peers/local-status"), null);
});
