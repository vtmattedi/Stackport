import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTopology, describeContainer, readContainers, type RawContainer, type TopologyRecords } from "../src/modules/maintenance/topology";
import { NGINX_CONTAINER } from "../src/shared/ingressNames";

const projects = [{ id: 7, name: "Shop", compose_name: "7-shop" }];
const raw = (name: string, extra: Partial<RawContainer> = {}): RawContainer => ({ Id: `${name}0123456789abcdef`, Name: `/${name}`, State: "running", Networks: {}, Ports: {}, ...extra });
const records = (extra: Partial<TopologyRecords> = {}): TopologyRecords => ({ domains: [], forwards: [], app: null, certificates: null, addresses: new Map(), ...extra });
const domain = (extra = {}) => ({ id: 1, projectId: 7, domain: "Shop.example.com", useSsl: true, service: "web", containerPort: 3000, managedDomainId: null, label: null, redirectApex: false, createdAt: "", updatedAt: "", ...extra });
const forward = { id: 3, projectId: 7, publicPort: 5432, service: "db", containerPort: 5432, lastError: null, createdAt: "", updatedAt: "", proxyProtocol: "off" as const, proxyAddress: null, backendTrust: "not-applicable" as const };
const both = (port: string) => [{ HostIp: "0.0.0.0", HostPort: port }, { HostIp: "::", HostPort: port }];
const web = raw("shop-web-1", { Compose: "7-shop", Service: "web" });
const db = raw("shop-db-1", { Compose: "7-shop", Service: "db" });
const proxy = raw("stackport-tcp-3", { Managed: "tcp-exposure", Ports: { "7000/tcp": both("5432") } });

test("a container keeps its addresses, its published ports once for both IP versions, and whether they are open to the world", () => {
  const c = describeContainer(raw("x", {
    Id: "abcdef0123456789",
    Networks: { b: { IPAddress: "172.20.0.3", Aliases: ["web", "abcdef012345"] }, host: {} },
    Ports: { "80/tcp": both("8080"), "3000/tcp": [{ HostIp: "127.0.0.1", HostPort: "3000" }], "9000/tcp": null },
  }), projects);
  assert.deepEqual(c.networks, [{ name: "b", ip: "172.20.0.3", aliases: ["web"] }]);
  assert.deepEqual(c.published.map((p) => [p.hostPort, p.public]), [[3000, false], [8080, true]]);
});

test("routes and forwards point at the project's service, and resolve certificates and addresses by hostname", () => {
  const topology = buildTopology([web, db, proxy], [], records({
    domains: [domain()], forwards: [forward],
    certificates: new Map([["shop.example.com", { status: "valid", expiresAt: null }]]),
    addresses: new Map([["shop.example.com", ["203.0.113.5"]]]),
  }), projects);
  assert.equal(topology.routes[0]!.containerId, web.Id.slice(0, 12));
  assert.deepEqual(topology.routes[0]!.addresses, ["203.0.113.5"]);
  assert.equal(topology.routes[0]!.certificate?.status, "valid");
  assert.equal(topology.forwards[0]!.listening, true);
  assert.equal(topology.forwards[0]!.containerId, db.Id.slice(0, 12));
  assert.deepEqual(topology.warnings.map((w) => w.id), ["forward:3:public"], "a healthy public forward is still marked; its own port is not flagged twice");
});

test("plain HTTP, certificate problems, a stopped service, a missing listener and unmanaged published ports are warned about", () => {
  const topology = buildTopology(
    [{ ...web, State: "exited" }, db, raw("adminer", { Ports: { "8080/tcp": both("8081") } }), raw("agent", { NetworkMode: "host" })], [],
    records({ domains: [domain({ useSsl: false }), domain({ id: 2, domain: "new.example.com", service: "", containerPort: null })], forwards: [forward], certificates: new Map([["shop.example.com", { status: "expiring", expiresAt: null }]]) }),
    projects);
  const found = topology.warnings.map((w) => w.id);
  for (const id of ["route:domain-1:down", "route:domain-1:http", "route:domain-1:cert", "route:domain-2:no-route", "forward:3:listener", "forward:3:public"]) assert.ok(found.includes(id), id);
  assert.equal(topology.warnings.filter((w) => w.target.type === "container").length, 2);
  assert.equal(topology.warnings[0]!.severity, "error");
});

test("a stopped nginx is the first thing reported, since every hostname depends on it", () => {
  const nginx = raw(NGINX_CONTAINER, { State: "exited" });
  const [first] = buildTopology([{ ...web, State: "exited" }, nginx], [], records({ domains: [domain()] }), projects).warnings;
  assert.equal(first!.id, `container:${nginx.Id.slice(0, 12)}:nginx`);
  assert.deepEqual(buildTopology([nginx], [], records(), projects).warnings, [], "without hostnames nothing depends on it");
});

test("Stackport's own loopback port is not a warning, and unknown certificates are not reported as missing", () => {
  const app = raw("stackport", { Compose: "stackport", Ports: { "3000/tcp": [{ HostIp: "127.0.0.1", HostPort: "3000" }] } });
  const topology = buildTopology([app], [], records({ app: { domain: "console.example.com", useSsl: true, port: 3000 } }), projects);
  assert.deepEqual(topology.warnings, []);
  assert.equal(topology.routes[0]!.containerId, app.Id.slice(0, 12));
});

test("containers are read in batches, and one that vanished does not fail the rest; no environment is asked for", async () => {
  const ids = Array.from({ length: 35 }, (_, i) => `c${i}`);
  let format = "";
  const run = async (args: string[]): Promise<string> => {
    if (args[0] === "ps") return ids.join("\n");
    format = args[4]!;
    const batch = args.slice(5);
    if (batch.includes("c33")) throw new Error("No such container: c33");
    return batch.map((id) => JSON.stringify({ Id: id })).join("\n");
  };
  assert.equal((await readContainers(run)).length, 34);
  assert.doesNotMatch(format, /Env\b|\.Config\.Env|json \.\}\}/);
});
