import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

const script = path.resolve(__dirname, "../scripts/ci/version-gate.sh");
const gate = (branch: string, head: string, base: string): { status: number | null; out: string } => {
  const run = spawnSync("bash", [script, branch, head, base], { encoding: "utf8" });
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
};

test("regular PRs can keep the version while release PRs have to advance it", () => {
  assert.equal(gate("feature/example", "1.3.8", "1.3.8").status, 0);
  assert.equal(gate("feature/example", "1.3.9", "1.3.8").status, 1);
  assert.equal(gate("release/next", "1.3.10", "1.3.9").status, 0);
  assert.equal(gate("release/next", "1.3.8", "1.3.8").status, 1);
  assert.match(gate("feature/example", "1.3.9", "1.3.10").out, /older than main/);
  assert.equal(gate("release/v1.3.9", "1.3.8", "1.3.7").status, 1);
  assert.equal(gate("release/v1.3.9", "1.3.9", "1.3.8").status, 0);
  assert.equal(gate("feature/example", "v1.3.9", "1.3.8").status, 1);
});
