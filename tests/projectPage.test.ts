import test from "node:test";
import assert from "node:assert/strict";
import { projectPath, resolveProjectTab } from "../client/src/lib/projectRoutes";
import { deploymentHistory, isRestorable } from "../client/src/lib/deploymentHistory";
import { appendLogLines, createLogReader, logLevel } from "../client/src/lib/logLines";
import { deploySteps, failureLines } from "../client/src/lib/deploySteps";
import { mergeVariables, variableProblem } from "../client/src/lib/env";
import { certificateNote, openPorts, routeFailure } from "../client/src/lib/ingress";
import type { ProjectDeploy, ProjectDeploymentRevision } from "../client/src/api/types";

const at = (minute: number): string => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();
const deploy = (id: string, minute: number, patch: Partial<ProjectDeploy> = {}): ProjectDeploy => ({
  id, projectId: 1, kind: "deploy", commitSha: null, commitMessage: null, commitAuthor: null, branch: "main",
  triggeredBy: "manual", status: "success", createdAt: at(minute), completedAt: at(minute + 2), hasLog: true, ...patch,
});
const revision = (id: number, minute: number, patch: Partial<ProjectDeploymentRevision> = {}): ProjectDeploymentRevision => ({
  id, projectId: 1, commitSha: `sha${id}`, branch: "main", composeFileName: "docker-compose.yml", status: "superseded",
  triggeredBy: "manual", blockedReason: null, createdAt: at(minute), rolledBackAt: null, healthFailedAt: null, ...patch,
});

test("a project address names the instance only when it is not the primary one", () => {
  const primary = { projectId: 5, id: 5, isPrimary: true };
  const preview = { projectId: 5, id: 9, isPrimary: false };
  assert.equal(projectPath(primary), "/projects/5");
  assert.equal(projectPath(primary, "logs"), "/projects/5/logs");
  assert.equal(projectPath(preview, "settings", "health"), "/projects/5/settings?instance=9#health");
});

test("old tab names lead to their new tab, unknown ones nowhere", () => {
  assert.deepEqual(resolveProjectTab(undefined), { tab: "overview", moved: false });
  assert.deepEqual(resolveProjectTab("logs"), { tab: "logs", moved: false });
  assert.deepEqual(resolveProjectTab("environment"), { tab: "variables", moved: true });
  assert.deepEqual(resolveProjectTab("tcp"), { tab: "domains", moved: true });
  assert.equal(resolveProjectTab("nope"), null);
});

test("a run and the version it produced are one entry", () => {
  const entries = deploymentHistory(
    [deploy("b", 30, { commitSha: "sha2" }), deploy("a", 10, { commitSha: "sha1" }), deploy("c", 50, { status: "failed" })],
    [revision(2, 32, { status: "active" }), revision(1, 12)],
  );
  assert.deepEqual(entries.map((e) => [e.key, e.state, e.revision?.id ?? null]), [["run-c", "failed", null], ["run-b", "live", 2], ["run-a", "previous", 1]]);
  assert.deepEqual(entries.map((e) => e.restorable), [false, false, true]);
});

test("a failed run started right after a deploy does not take its live version", () => {
  const again = { ...deploy("b", 12, { commitSha: "sha1", status: "failed" as const }), createdAt: new Date(Date.parse(at(12)) + 30_000).toISOString(), completedAt: at(14) };
  const entries = deploymentHistory([again, deploy("a", 10, { commitSha: "sha1" })], [revision(1, 12, { status: "active" })]);
  assert.deepEqual(entries.map((e) => [e.key, e.state]), [["run-b", "failed"], ["run-a", "live"]]);
});

test("a version whose run is no longer on record keeps its own entry", () => {
  const entries = deploymentHistory([deploy("b", 30, { commitSha: "other" })], [revision(1, 31, { status: "active" })]);
  assert.deepEqual(entries.map((e) => e.key), ["version-1", "run-b"]);
  assert.equal(entries[0].state, "live");
});

test("a version identical to the live one is not offered for restoring", () => {
  const live = revision(2, 5, { status: "active", commitSha: "same" });
  assert.equal(isRestorable(revision(1, 1, { commitSha: "same" }), live), false);
  assert.equal(isRestorable(revision(1, 1), live), true);
  assert.equal(isRestorable(revision(1, 1, { composeFileName: null }), live), false);
});

test("log chunks cut anywhere become whole lines with their time and level", () => {
  let id = 0;
  const read = createLogReader("web", () => ++id);
  assert.deepEqual(read("2026-01-01T10:00:00.123Z hel"), []);
  const lines = read("lo\r\n2026-01-01T10:00:01Z \u001b[31mError: no db\u001b[0m\nplain\n");
  assert.deepEqual(lines.map((l) => [l.at, l.text, l.level]), [
    ["2026-01-01T10:00:00.123Z", "hello", null], ["2026-01-01T10:00:01Z", "Error: no db", "error"], [null, "plain", null],
  ]);
  assert.equal(logLevel("build finished with 0 errors"), null);
  assert.equal(logLevel("DeprecationWarning: x"), null);
  assert.equal(logLevel("WARN slow query"), "warn");
});

test("lines of two containers are put in time order and the oldest are dropped", () => {
  let id = 0;
  const web = createLogReader("web", () => ++id)("2026-01-01T10:00:01Z a\n2026-01-01T10:00:03Z c\n");
  const db = createLogReader("db", () => ++id)("2026-01-01T10:00:02Z b\n");
  const merged = appendLogLines(web, db, 10);
  assert.deepEqual(merged.map((l) => l.text), ["a", "b", "c"]);
  assert.deepEqual(appendLogLines(web, db, 2).map((l) => l.text), ["b", "c"]);
  assert.equal(appendLogLines(merged, [], 10), merged);
});

test("deploy steps follow the reported phase and stop where a run failed", () => {
  const run = { kind: "deploy", healthCheck: true, log: "", ok: null };
  assert.deepEqual(deploySteps({ ...run, phase: "building" }).map((s) => s.state), ["done", "now", "next", "next"]);
  assert.deepEqual(deploySteps({ ...run, phase: "starting", log: "Health check: waiting" }).map((s) => s.state), ["done", "done", "done", "now"]);
  assert.deepEqual(deploySteps({ ...run, phase: "building", ok: false }).map((s) => s.state), ["done", "failed", "next", "next"]);
  assert.deepEqual(deploySteps({ ...run, phase: "starting", ok: true }).map((s) => s.state), ["done", "done", "done", "done"]);
  assert.deepEqual(deploySteps({ kind: "restart", healthCheck: false, log: "", ok: null, phase: null }).map((s) => s.label), ["Start"]);
  assert.deepEqual(deploySteps({ kind: "compose", healthCheck: false, log: "", ok: null, phase: "preparing" }).map((s) => s.state), ["now", "next"]);
});

test("a failed run is explained by its error lines", () => {
  assert.deepEqual(failureLines("step 1\nERROR: failed to solve\nstep 2\n\n", 2), ["ERROR: failed to solve"]);
  assert.deepEqual(failureLines("one\ntwo\nthree\n", 2), ["two", "three"]);
});

test("a certificate is described by how long it lasts, or by what is missing", () => {
  const now = Date.UTC(2026, 0, 1);
  const until = (days: number) => new Date(now + days * 86_400_000).toISOString();
  assert.deepEqual(certificateNote(true, undefined, now), { text: "No certificate yet", tone: "bad" });
  assert.deepEqual(certificateNote(false, undefined, now), { text: "HTTP only", tone: "idle" });
  assert.deepEqual(certificateNote(true, { status: "valid", expiresAt: until(60) }, now), { text: "HTTPS, 60 days left", tone: "ok" });
  assert.deepEqual(certificateNote(true, { status: "expiring", expiresAt: until(1) }, now), { text: "HTTPS, 1 day left", tone: "warn" });
  assert.equal(certificateNote(true, { status: "expired", expiresAt: until(-1) }, now).tone, "bad");
  assert.equal(routeFailure("connection-refused"), "Nothing listens on this port");
  assert.equal(routeFailure("something-new"), "The proxy cannot reach it");
});

test("pasted variables replace a name that is already there and keep the rest", () => {
  const merged = mergeVariables([{ key: "A", value: "1" }, { key: "", value: "" }, { key: "B", value: "2" }], [{ key: "B", value: "3" }, { key: "C", value: "4" }]);
  assert.deepEqual(merged, { variables: [{ key: "A", value: "1" }, { key: "B", value: "3" }, { key: "C", value: "4" }], added: 1, replaced: 1 });
});

test("variables that a shell would not take are named before saving", () => {
  assert.equal(variableProblem([{ key: "A_1", value: "" }, { key: "", value: "" }]), null);
  assert.match(variableProblem([{ key: "1A", value: "" }]) ?? "", /^1A is not a valid name/);
  assert.equal(variableProblem([{ key: "A", value: "1" }, { key: "A ", value: "2" }]), "A is there twice.");
  assert.equal(variableProblem([{ key: "", value: "x" }]), "Give every value a name.");
});

test("the reason of a failure includes exit codes of more than one digit", () => {
  assert.deepEqual(failureLines("step 1\nprocess exited with code 137\ncleaning up"), ["process exited with code 137"]);
});

test("ports open to any address are told from the ones only this server reaches", () => {
  assert.deepEqual(openPorts("0.0.0.0:5432->5432/tcp, [::]:5432->5432/tcp, 127.0.0.1:9000->9000/tcp, 80/tcp"), [5432]);
  assert.deepEqual(openPorts(":::8080->80/tcp"), [8080]);
  assert.deepEqual(openPorts("3000/tcp"), []);
});

test("a run that is not a deploy is one step, so it claims nothing about building or starting", () => {
  const input = { phase: null, healthCheck: true, log: "", ok: false };
  assert.deepEqual(deploySteps({ kind: "backup", ...input }).map(({ id, state }) => [id, state]), [["run", "failed"]]);
  assert.deepEqual(deploySteps({ kind: "restart", ...input }).map(({ id }) => id), ["start", "health"]);
});
