import assert from "node:assert/strict";
import { test } from "node:test";
import { condense, headline, needs, summarizeProject, timeUntil, upcoming, type ProjectSummary } from "../client/src/lib/overview";
import type { HomeIssue, HomeProject, HomeState } from "../client/src/lib/homeStatus";
import type { ComposeStack } from "../client/src/api/types";

const NOW = Date.parse("2026-06-01T12:00:00Z");
const inDays = (days: number): string => new Date(NOW + days * 86_400_000).toISOString();
const issue = (projectId: number | null, code: string, severity: "warning" | "critical" = "warning"): HomeIssue =>
  ({ id: `${code}:${projectId ?? "host"}`, severity, code, scope: projectId === null ? "host" : "project", projectId, subject: projectId === null ? "Disk" : "shop", message: "The message.", since: inDays(-1) });
const seen = (id: number, displayState: HomeState, alerts: HomeIssue[] = []): HomeProject =>
  ({ id, name: "shop", state: "ready", reason: null, displayState, alerts, containers: { running: 1, total: 2 }, group: null, health: "ok", lastCheckedAt: null, traffic: null });
const of = (...states: [ProjectSummary["status"], boolean?][]) => states.map(([status, needsLook = false]) => ({ status, needs: needsLook }));

test("the title says how many projects are up and what the rest are", () => {
  assert.deepEqual(headline(of(["ready"], ["ready"], ["ready"])), { title: "All 3 projects are live", detail: "" });
  assert.deepEqual(headline(of(["ready"])), { title: "Your project is live", detail: "" });
  assert.deepEqual(headline(of(["ready", true], ["ready"], ["down", true], ["paused"])), { title: "2 of 4 projects are live", detail: "1 is down, 1 is paused, and 1 live project needs a look" });
  assert.equal(headline(of(["unknown"], ["unknown"])).title, "The state of your projects is not confirmed");
  assert.equal(headline(of(["ready"], ["starting"], ["problem"])).detail, "1 is unstable and 1 is starting");
  assert.equal(headline(of(["ready"], ["ready"]), true).title, "Both projects were live");
  assert.equal(headline([]).title, "No projects yet");
});

test("a project shows its main instance's state, and says when another one is in trouble", () => {
  const instances = [{ id: 1, isPrimary: true, instanceName: "main" }, { id: 2, isPrimary: false, instanceName: "v2" }];
  const other = summarizeProject(instances, new Map([[1, seen(1, "ready")], [2, seen(2, "down")]]));
  assert.deepEqual(other, { status: "ready", needs: true, label: "Live, v2 is down", note: "v2 is down", reason: null, unchecked: false, plates: 2 });
  const failed = summarizeProject(instances, new Map([[1, seen(1, "ready", [issue(1, "project_deploy_failed")])]]));
  assert.equal(failed.label, "Live, deploy failed");
  assert.equal(summarizeProject(instances, new Map()).status, "unknown");
  const unstable = summarizeProject(instances, new Map([[1, { ...seen(1, "problem"), reason: "web restarted 4 times in 5 minutes" }]]));
  assert.deepEqual([unstable.label, unstable.reason], ["Unstable", "web restarted 4 times in 5 minutes."]);
  const bare = summarizeProject(instances, new Map([[1, { ...seen(1, "ready"), health: "none" as const }]]));
  assert.deepEqual([bare.label, bare.needs, bare.unchecked], ["Live, not checked", false, true]);
});

test("what needs a hand is one entry per project, with the fix first", () => {
  const stack = { name: "shop", status: "exited", configFiles: [], containers: [
    { id: "a", name: "shop-web-1", service: "web", image: "", state: "exited", status: "Exited (1) 12 minutes ago", ports: "", healthCheckIgnored: false, stats: null },
  ] } as ComposeStack;
  const alerts = [issue(1, "project_down", "critical"), issue(null, "host_disk_low"), issue(1, "project_deploy_failed")];
  const list = needs(alerts, new Map([[1, seen(1, "down", alerts)]]), new Map([[1, { composeName: "shop" }]]), [stack]);
  assert.deepEqual(list.map(({ title }) => title), ["shop is down", "The disk is nearly full"]);
  assert.deepEqual(list[0]!.details, ["web: Exited (1) 12 minutes ago", "Failed to deploy."]);
  assert.deepEqual(list[0]!.actions.map(({ label }) => label), ["Restart", "Open logs"]);
  const gone = needs(alerts.slice(0, 1), new Map(), new Map([[1, { composeName: "shop" }]]), []);
  assert.deepEqual(gone[0]!.actions[0], { label: "Deploy", run: "deploy" });
});

test("a failed deploy of a live project says the old version still runs", () => {
  const [need] = needs([issue(1, "project_deploy_failed")], new Map([[1, seen(1, "ready")]]), new Map(), []);
  assert.deepEqual(need!.details, ["The previous version is still live."]);
});

test("coming up lists what is close, soonest first, and one certificate when none is", () => {
  const items = upcoming({
    now: NOW, reclaimable: "6.4GB (52%)",
    certificates: [{ domain: "a.example.com", expiresAt: inDays(60), status: "valid" }, { domain: "b.example.com", expiresAt: inDays(10), status: "expiring" }],
    schedules: [{ scope: "full", enabled: true, nextRun: NOW + 3_600_000 }, { scope: "configuration", enabled: false, nextRun: null }],
    tokens: [{ id: 1, name: "ci", expiresAt: inDays(5), revokedAt: null }, { id: 2, name: "old", expiresAt: inDays(5), revokedAt: inDays(-1) }],
  });
  assert.deepEqual(items.map(({ id, tone }) => [id, tone]), [["backup:full", "ok"], ["token:1", "warn"], ["certificate:b.example.com", "warn"], ["docker", "ok"]]);
  assert.deepEqual(upcoming({ now: NOW, certificates: [{ domain: "a.example.com", expiresAt: inDays(60), status: "valid" }], reclaimable: "120MB (3%)" }).map(({ id }) => id), ["certificate:a.example.com"]);
  assert.equal(upcoming({ now: NOW, certificates: [{ domain: "x", expiresAt: inDays(-1), status: "expired" }] })[0]!.tone, "bad");
});

test("times ahead and condensed series", () => {
  assert.deepEqual([null, inDays(-1), new Date(NOW + 5 * 60_000).toISOString(), inDays(0.1), inDays(1), inDays(12)].map((at) => timeUntil(at, NOW)),
    ["any time", "now", "in 5 min", "in 2 hours", "in 1 day", "in 12 days"]);
  assert.deepEqual(condense([1, 3, null, null], 2), [2, null]);
  assert.deepEqual(condense([1, 2]), [1, 2]);
});
