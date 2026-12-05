import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, getDatabase, initializeDatabase } from "../src/config/database";
import { getProjectResourceSnapshot, getProjectResourcesSummary, getProjectResourcesTimeseries } from "../src/modules/observability/queries/projectResources";
import { createProject } from "../src/modules/projects/operations";
import { projectMemoryDenominators, reconcileStackUsage } from "../src/modules/observability/samplers/projects";

before(() => { initializeDatabase(); });
after(() => { closeDatabase(); });

test("resource totals require every expected running container exactly once", () => {
  const ps = (id: string, stack: string, state = "running") => JSON.stringify({ ID: id, State: state, Labels: `com.docker.compose.project=${stack}` });
  const stats = (id: string) => JSON.stringify({ ID: id, CPUPerc: "2%", MemUsage: "1MiB / 20MiB", NetIO: "0B / 0B" });
  const inventory = [ps("a", "shop"), ps("b", "shop"), ps("c", "another"), ps("d", "shop", "exited")].join("\n");
  const complete = [stats("a"), stats("b"), stats("c")].join("\n");
  assert.equal(reconcileStackUsage(inventory, complete, inventory)?.byStack.get("shop")?.cpuPercent, 4);
  for (const partial of [[stats("a"), stats("c")], [stats("a"), stats("a"), stats("b"), stats("c")]]) {
    const result = reconcileStackUsage(inventory, partial.join("\n"), inventory);
    assert.deepEqual([...result!.incomplete], ["shop"]);
    assert.equal(result!.byStack.has("shop"), false);
    assert.equal(result!.byStack.has("another"), true);
  }
  assert.equal(reconcileStackUsage(inventory, complete + "\n{malformed", inventory), null);
  const after = inventory.replace(ps("b", "shop"), ps("b", "shop", "exited"));
  assert.deepEqual([...reconcileStackUsage(inventory, complete, after)!.incomplete], ["shop"]);
});

test("resource history accepts ISO timestamps and distinguishes missing counter deltas from zero", () => {
  const project = createProject({ name: "resource-samples", sourceType: "upload" });
  const db = getDatabase();
  const latest = new Date().toISOString();
  const old = new Date(Date.now() - 80 * 60_000).toISOString();
  const sample = db.prepare(`INSERT INTO project_resource_samples
    (project_id, cpu_percent, mem_used_mb, mem_limit_mb, mem_percent, net_rx_mb, net_tx_mb, sampled_at)
    VALUES (?, 0, 1, 100, 1, ?, ?, ?)`);
  sample.run(project.id, null, null, latest);
  sample.run(project.id, 450, 450, old);
  db.prepare("INSERT INTO project_folder_size_samples (project_id, size_bytes, sampled_at) VALUES (?, ?, ?)")
    .run(project.id, 2 * 1024 * 1024, latest);

  const snapshot = getProjectResourceSnapshot(project.id, 1);
  assert.equal(snapshot.latest?.cpuPercent, 0);
  assert.equal(snapshot.latest?.memHostPercent, null, "legacy percentages retain their original denominator");
  assert.equal(snapshot.latest?.memPercent, 1);
  assert.equal(snapshot.history[0]?.memUsedMaxMb, 1);
  assert.equal(snapshot.latest?.netRxMb, null);
  assert.equal(snapshot.history.length, 1);
  assert.equal(snapshot.history[0]?.netRxMb, null);
  assert.equal(getProjectResourcesSummary(1).find(({ projectId }) => projectId === project.id)?.netRxMb, null);
  assert.equal(getProjectResourcesTimeseries([project.id], 1, "disk").series[0]?.values.at(-1), 2);
  assert.equal(getProjectResourcesTimeseries([project.id], 1, "net").series[0]?.values.at(-1), null);

  sample.run(project.id, 0, 0, latest);
  assert.equal(getProjectResourcesTimeseries([project.id], 1, "net").series[0]?.values.at(-1), 0);
});

test("memory use, host share and explicit bounds have separate denominators", () => {
  const gib = 1024 ** 3;
  const memory = ["a", "b", "c"].map(id => ({ id, usedMb: 1024 }));
  const usage = { memory, memUsedMb: 3072 };
  const limits = (values: number[]) => new Map(values.map((value, index) => [memory[index]!.id, value * gib]));
  assert.deepEqual(projectMemoryDenominators(usage, 8 * gib, limits([0, 0, 0])), {
    memHostPercent: 37.5, memConfiguredLimitMb: null, memConfiguredUsedMb: null, memLimitScope: "none",
  });
  assert.deepEqual(projectMemoryDenominators(usage, 8 * gib, limits([2, 0, 4])), {
    memHostPercent: 37.5, memConfiguredLimitMb: 6144, memConfiguredUsedMb: 2048, memLimitScope: "some",
  });
  assert.deepEqual(projectMemoryDenominators(usage, null, limits([2, 2, 2])), {
    memHostPercent: null, memConfiguredLimitMb: 6144, memConfiguredUsedMb: 3072, memLimitScope: "all",
  });
  assert.equal(projectMemoryDenominators(usage, 8 * gib, limits([2, 0])).memLimitScope, null);
});
