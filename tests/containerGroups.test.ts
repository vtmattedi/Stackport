import assert from "node:assert/strict";
import { test } from "node:test";
import type { ComposeStack, ContainerInfo } from "../client/src/api/types";
import { containerGroups, matchesContainer, memoryBytes, stackState } from "../client/src/lib/containers";

const container = (name: string, state = "running", mem = "10MiB / 1GiB", cpu = "1.50%"): ContainerInfo => ({
  id: name, name, service: null, image: `${name}:latest`, state, status: state, ports: "", healthCheckIgnored: false,
  stats: state === "running" ? { cpu, mem, memPerc: "1%", netIO: "", blockIO: "" } : null,
});
const stack = (name: string, containers: ContainerInfo[]): ComposeStack => ({ name, status: "", configFiles: [], containers });

test("a stack named after a project belongs to it; the rest stay apart", () => {
  const groups = containerGroups([stack("4-shop", [container("web"), container("db")]), stack("monitoring", [container("grafana", "exited")]), stack("9-gone", [container("x")])], [container("watchtower")], [{ id: 4, name: "Shop" }]);
  const byName = new Map(groups.map((group) => [group.name, group]));
  assert.equal(byName.get("Shop")?.kind, "project");
  assert.equal(byName.get("Shop")?.instanceId, 4);
  assert.equal(byName.get("Shop")?.cpu, 3);
  assert.equal(byName.get("Shop")?.memory, "20 MiB");
  assert.equal(byName.get("monitoring")?.kind, "stack");
  assert.equal(byName.get("monitoring")?.cpu, null);
  assert.equal(byName.get("9-gone")?.kind, "stack");
  assert.equal(byName.get("watchtower")?.kind, "single");
});

test("states and memory figures", () => {
  assert.equal(stackState([{ state: "running" }, { state: "exited" }]), "partial");
  assert.equal(stackState([]), "stopped");
  assert.equal(memoryBytes("1.5GiB / 4GiB"), 1.5 * 1024 ** 3);
  assert.equal(memoryBytes("--"), null);
});

test("the search reads project, container and image", () => {
  const group = { name: "Shop", stack: stack("4-shop", []) };
  assert.equal(matchesContainer(group, container("db"), "shop db:latest"), true);
  assert.equal(matchesContainer(group, container("db"), "redis"), false);
});
