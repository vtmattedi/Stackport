import assert from "node:assert/strict";
import { test } from "node:test";
import type { Topology, TopologyContainer, TopologyRoute } from "../client/src/api/types";
import { buildMap, filterBlocks, litWays, lookList } from "../client/src/pages/server/networkMap/model";

const container = (id: string, projectId: number | null, networks: string[], extra: Partial<TopologyContainer> = {}): TopologyContainer => ({
  id, name: id, image: "", state: "running", health: null, role: projectId === null ? "other" : "project", projectId, group: projectId === null ? "Other" : `P${projectId}`,
  service: id, networks: networks.map((name) => ({ name, ip: null, aliases: [] })), exposedPorts: [], published: [], hostNetwork: false, ...extra,
});
const route = (hostname: string, projectId: number, containerId: string | null): TopologyRoute => ({
  id: hostname, hostname, projectId, group: `P${projectId}`, service: "web", containerPort: 3000, useSsl: true, certificate: null, addresses: [], containerId,
});
const topology = (extra: Partial<Topology>): Topology => ({ generatedAt: "", networks: [], containers: [], routes: [], forwards: [], warnings: [], ...extra });
const nginx = container("nginx", null, ["stackport-proxy"], { role: "nginx", published: [{ hostIp: "0.0.0.0", hostPort: 443, containerPort: 443, protocol: "tcp", public: true }] });
const names = (map: ReturnType<typeof buildMap>) => map.blocks.map(({ projects }) => projects.map(({ name }) => name));

test("projects on a network they share are one block, even through a third; nginx's own network ties nobody together", () => {
  const map = buildMap(topology({ containers: [nginx,
    container("a", 1, ["one", "stackport-proxy"]), container("b", 2, ["two", "stackport-proxy"]), container("c", 3, ["one", "two"]), container("d", 4, ["four", "stackport-proxy"])] }));
  assert.deepEqual(names(map), [["P1", "P2", "P3"], ["P4"]]);
  assert.deepEqual(map.blocks[0]!.shared, ["one", "two"]);
  assert.deepEqual(map.blocks[1]!.projects[0]!.networks, ["four"]);
  assert.equal(map.nginx?.id, "nginx");
});

test("projects that can be reached come first, and their containers follow the order of what reaches them", () => {
  const map = buildMap(topology({ containers: [container("quiet", 1, []), container("db", 2, []), container("web", 2, [])], routes: [route("x.example.com", 2, "web")] }));
  assert.deepEqual(names(map), [["P2"], ["P1"]]);
  assert.deepEqual(map.blocks[0]!.projects[0]!.containers.map(({ id }) => id), ["web", "db"]);
});

test("a hostname of a project without a container is still on the map", () => {
  const [block] = buildMap(topology({ routes: [route("x.example.com", 9, null)] })).blocks;
  assert.equal(block!.projects[0]!.name, "P9");
  assert.equal(block!.projects[0]!.ways[0]!.containerId, null);
});

test("ports that skip nginx are ways in; ones only this server can reach, and nginx's own, are not", () => {
  const port = (hostPort: number, open: boolean) => ({ hostIp: "", hostPort, containerPort: 80, protocol: "tcp", public: open });
  const { blocks } = buildMap(topology({ containers: [nginx, container("a", 1, [], { published: [port(8080, true), port(9000, false)] }), container("off", 1, [], { state: "exited", published: [port(8081, true)] }), container("agent", null, [], { hostNetwork: true })] }));
  assert.deepEqual(blocks.flatMap(({ projects }) => projects.flatMap(({ ways }) => ways.map(({ title }) => title))), ["TCP port 8080", "Any port it opens"]);
});

test("filters keep whole projects, and pointing at something lights the ways that lead to it", () => {
  const data = topology({
    containers: [nginx, container("web", 1, ["stackport-proxy"]), container("db", 1, []), container("blog", 2, ["stackport-proxy"])],
    routes: [route("shop.example.com", 1, "web"), route("blog.example.com", 2, "blog")],
    warnings: [{ id: "1", severity: "error", target: { type: "route", id: "blog.example.com" }, message: "a" }, { id: "2", severity: "warning", target: { type: "route", id: "blog.example.com" }, message: "b" }, { id: "3", severity: "info", target: { type: "container", id: "db" }, message: "c" }],
  });
  const { blocks } = buildMap(data);
  assert.deepEqual(filterBlocks(data, blocks, { query: "P1 db", show: "all" }).map(({ projects }) => projects[0]!.containers.length), [2]);
  assert.deepEqual(filterBlocks(data, blocks, { query: "", show: "look" }).map(({ key }) => key), ["instance:2"]);
  assert.deepEqual(filterBlocks(data, blocks, { query: "", show: "ports" }), []);
  assert.deepEqual([...litWays(blocks, "nginx", { type: "container", id: "web" })], ["route:shop.example.com"]);
  assert.equal(litWays(blocks, "nginx", { type: "container", id: "nginx" }).size, 2);
  assert.equal(litWays(blocks, "nginx", { type: "container", id: "db" }).size, 0);
  assert.deepEqual(lookList(data).map(({ warning, more }) => [warning.id, more]), [["1", 1]]);
});
