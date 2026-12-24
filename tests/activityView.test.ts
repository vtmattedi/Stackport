import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActivityItem } from "../client/src/api/types";
import { activityLink, dayLabel, groupByDay } from "../client/src/lib/activity";

const now = new Date(2026, 6, 15, 9, 0);
const at = (day: number, hour: number) => new Date(2026, 6, day, hour).toISOString();

test("days read as people say them", () => {
  assert.equal(dayLabel(at(15, 1), now), "Today");
  assert.equal(dayLabel(at(14, 23), now), "Yesterday");
  assert.equal(dayLabel(at(10, 12), now), "Friday 10 July");
  assert.equal(dayLabel("nonsense", now), "Unknown day");
});

test("neighbours on the same day share a heading", () => {
  const items = [at(15, 8), at(15, 7), at(14, 20)].map((time, index) => ({ id: String(index), at: time }) as ActivityItem);
  assert.deepEqual(groupByDay(items, now).map(({ label, items: list }) => [label, list.length]), [["Today", 2], ["Yesterday", 1]]);
});

test("each kind of change links to the page it belongs to", () => {
  const link = (action: string, instanceId: number | null = null, kind: ActivityItem["kind"] = "change") => activityLink({ action, instanceId, kind });
  assert.equal(link("deploy", 4, "deploy"), "/instances/4/deployments");
  assert.equal(link("project.env-write", 4), "/instances/4/variables");
  assert.equal(link("project.domain-add", 4), "/instances/4/domains");
  assert.equal(link("project.rename", 4), "/instances/4");
  assert.equal(link("system.nginx-app-config"), "/domains/console");
  assert.equal(link("nginx-apply"), "/domains/proxy");
  assert.equal(link("docker.network-create"), "/server/network");
  assert.equal(link("login", null, "sign-in"), null);
});
