import { formatCidr, parseCidr } from "../../shared/cidr";

export type ProxyProtocol = "off" | "v1" | "v2";
export const HAPROXY_IMAGE = "haproxy:3.2.9-alpine";
export const HAPROXY_PORT = 1024;

export function safeProxyPeer(add: unknown, drop: unknown): boolean {
  const capabilities = (value: unknown) => new Set(Array.isArray(value) ? value.map((entry) => String(entry).toUpperCase().replace(/^CAP_/, "")) : []);
  const added = capabilities(add);
  const dropped = capabilities(drop);
  return !["ALL", "NET_RAW", "NET_ADMIN"].some((entry) => added.has(entry)) && (dropped.has("ALL") || dropped.has("NET_RAW"));
}

export function checkProxyPeerConfig(resolved: unknown): void {
  const { services } = (resolved ?? {}) as { services?: Record<string, { cap_add?: unknown; cap_drop?: unknown }> };
  for (const [service, definition] of Object.entries(services ?? {})) {
    if (!safeProxyPeer(definition.cap_add, definition.cap_drop)) {
      throw new Error(`Service "${service}" must drop NET_RAW and leave NET_RAW and NET_ADMIN disabled while this project uses PROXY protocol.`);
    }
  }
}

export function proxyAddressPool(subnet: string): { dynamicRange: string; reserved: string[] } {
  const network = parseCidr(subnet);
  if (!network || network.prefix !== 27) throw new Error("Expected a Stackport /27 ingress network.");
  return {
    dynamicRange: formatCidr({ start: network.start, prefix: 28 }),
    reserved: Array.from({ length: 15 }, (_, offset) => formatCidr({ start: network.start + 16 + offset, prefix: 32 }).split("/")[0]),
  };
}

export function renderTcpProxy(alias: string, port: number, protocol: "v1" | "v2"): string {
  if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(alias) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid TCP proxy target.");
  }
  return `global
  log stdout format raw local0
  maxconn 512
  nbthread 2
defaults
  log global
  mode tcp
  option tcplog
  timeout connect 3s
  timeout client 1h
  timeout server 1h
resolvers docker
  nameserver embedded 127.0.0.11:53
  hold valid 5s
frontend public
  bind :${HAPROXY_PORT}
  default_backend project
backend project
  server service ${alias}:${port} resolvers docker resolve-prefer ipv4 init-addr none ${protocol === "v1" ? "send-proxy" : "send-proxy-v2"}
`;
}
