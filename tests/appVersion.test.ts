import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import { checkForUpdates, getAppVersion, getUpdateSummary } from "../src/modules/maintenance/version";

const origin = fs.mkdtempSync(path.join(os.tmpdir(), "stackport-origin-"));
process.on("exit", () => fs.rmSync(origin, { recursive: true, force: true }));
const sha: Record<string, string> = {};

function git(...args: string[]): string {
  return execFileSync("git", ["-C", origin, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
}

function commit(name: string): string {
  git("commit", "--quiet", "--allow-empty", "-m", name);
  return (sha[name] = git("rev-parse", "HEAD"));
}

// main: a - b - c - d - e, stable at c, the server runs b.
before(() => {
  git("init", "--quiet", "--initial-branch=main");
  for (const name of ["a", "b", "c", "d", "e"]) commit(name);
  git("branch", "stable", sha.c);
  process.env["STACKPORT_REPO_URL"] = origin;
  process.env["GIT_BRANCH"] = "stable";
  process.env["STACKPORT_COMMIT"] = sha.b;
});

test("lists what Update installs and what is still waiting on CI", async () => {
  const result = await checkForUpdates(null);
  assert.equal(result.ok, true, result.error ?? "");
  assert.equal(result.current?.message, "b");
  assert.deepEqual(result.available.map(c => c.message), ["c"]);
  assert.deepEqual(result.pending.map(c => c.message), ["e", "d"]);
});

test("a server ahead of stable has nothing to install and doesn't list what it runs as pending", async () => {
  process.env["STACKPORT_COMMIT"] = sha.d;
  try {
    const result = await checkForUpdates(null);
    assert.deepEqual(result.available, []);
    assert.deepEqual(result.pending.map(c => c.message), ["e"]);
  } finally {
    process.env["STACKPORT_COMMIT"] = sha.b;
  }
});

test("the running version is one commit, described from the cache", async () => {
  const version = await getAppVersion();
  assert.equal(version.commit?.sha, sha.b);
  assert.equal(version.commit?.message, "b");
});

test("concurrent checks share one fetch", async () => {
  const [a, b] = [checkForUpdates(null), checkForUpdates(null)];
  assert.equal(a, b);
  await a;
});

test("a missing repository is reported, not thrown", async () => {
  const saved = process.env["STACKPORT_REPO_URL"];
  delete process.env["STACKPORT_REPO_URL"];
  try {
    const result = await checkForUpdates(null);
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /not configured/);
  } finally {
    process.env["STACKPORT_REPO_URL"] = saved;
  }
});

test("only listed forward releases appear and withdrawn installations are identified", async () => {
  git("branch", "-f", "stable", sha.e);
  git("switch", "--orphan", "release-catalog");
  fs.writeFileSync(path.join(origin, "releases.tsv"), [
    "stackport-releases-v1",
    `v1.8.0\t${sha.c}\t2026-12-09\tavailable`,
    `v1.8.1\t${sha.d}\t2026-12-10\tavailable`,
    `v1.8.2\t${sha.e}\t2026-12-11\twithdrawn`,
    "",
  ].join("\n"));
  git("add", "releases.tsv");
  git("commit", "-m", "release catalog");
  const result = await checkForUpdates(null);
  assert.equal(result.ok, true, result.error ?? "");
  assert.equal(result.mode, "release");
  assert.deepEqual(result.releases.map(({ tag }) => tag), ["v1.8.1", "v1.8.0"]);
  assert.deepEqual(result.available, []);
  process.env["STACKPORT_COMMIT"] = sha.e.slice(0, 7);
  const withdrawn = await checkForUpdates(null);
  assert.equal(withdrawn.installedRelease?.withdrawn, true);
  assert.deepEqual(withdrawn.releases, []);
});

test("older available releases are offered as downgrades only from v1.12.0, never withdrawn ones", async () => {
  fs.writeFileSync(path.join(origin, "releases.tsv"), [
    "stackport-releases-v1",
    `v1.11.0\t${sha.a}\t2026-12-01\tavailable`,
    `v1.12.0\t${sha.b}\t2026-12-02\tavailable`,
    `v1.12.1\t${sha.c}\t2026-12-03\tavailable`,
    `v1.12.2\t${sha.d}\t2026-12-04\twithdrawn`,
    "",
  ].join("\n"));
  git("add", "releases.tsv");
  git("commit", "-m", "downgrade catalog");
  process.env["STACKPORT_COMMIT"] = sha.d;
  const result = await checkForUpdates(null);
  assert.equal(result.ok, true, result.error ?? "");
  assert.deepEqual(result.downgrades.map(({ tag }) => tag), ["v1.12.1", "v1.12.0"]);
  assert.deepEqual(result.releases, []);
});

test("the last good check is kept as a summary, flagging a withdrawn installation and the newest release", async () => {
  const summary = getUpdateSummary;
  // Running the withdrawn v1.12.2: the summary says so, offers no newer release and counts the older ones.
  const withdrawn = summary();
  assert.equal(withdrawn?.installedWithdrawn, true);
  assert.equal(withdrawn?.installed, "v1.12.2");
  assert.equal(withdrawn?.latest, null);
  assert.equal(withdrawn?.downgrades, 2);
  // A failed check does not replace it.
  const saved = process.env["STACKPORT_REPO_URL"];
  delete process.env["STACKPORT_REPO_URL"];
  try { assert.equal((await checkForUpdates(null)).ok, false); } finally { process.env["STACKPORT_REPO_URL"] = saved; }
  assert.equal(summary()?.installedWithdrawn, true);
  // Moving back to v1.12.0 on a newer catalog: the newest release is offered.
  process.env["STACKPORT_COMMIT"] = sha.b;
  await checkForUpdates(null);
  assert.equal(summary()?.installedWithdrawn, false);
  assert.equal(summary()?.latest?.tag, "v1.12.1");
});
