import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, getDatabase, initializeDatabase } from "../src/config/database";
import { getProjectResourceSnapshot, getProjectResourcesSummary, getProjectResourcesTimeseries } from "../src/modules/observability/queries/projectResources";
import { createProject } from "../src/modules/projects/operations";

before(() => { initializeDatabase(); });
after(() => { closeDatabase(); });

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
  assert.equal(snapshot.latest?.netRxMb, null);
  assert.equal(snapshot.history.length, 1);
  assert.equal(snapshot.history[0]?.netRxMb, null);
  assert.equal(getProjectResourcesSummary(1).find(({ projectId }) => projectId === project.id)?.netRxMb, null);
  assert.equal(getProjectResourcesTimeseries([project.id], 1, "disk").series[0]?.values.at(-1), 2);
  assert.equal(getProjectResourcesTimeseries([project.id], 1, "net").series[0]?.values.at(-1), null);

  sample.run(project.id, 0, 0, latest);
  assert.equal(getProjectResourcesTimeseries([project.id], 1, "net").series[0]?.values.at(-1), 0);
});
