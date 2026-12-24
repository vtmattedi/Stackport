import assert from "node:assert/strict";
import { test } from "node:test";
import type { CertbotEntry, HostnameOverview } from "../client/src/api/types";
import { certificateWork, hostnameRows, matchesHostname } from "../client/src/lib/hostnames";

const host = (domain: string, extra: Partial<HostnameOverview> = {}): HostnameOverview => ({
  id: 1, projectId: 1, instanceId: 1, projectName: "shop", instanceName: "shop", isPrimary: true, domain, baseDomain: null, label: null,
  alsoAnswers: null, service: "web", containerPort: 3000, useSsl: true, certificate: null, ...extra,
});
const cert = (domain: string, status: CertbotEntry["status"]): CertbotEntry => ({
  domain, type: "project", hasCertificate: status !== "missing", status, expiresAt: null, issuer: null, path: null,
} as unknown as CertbotEntry);

test("a hostname listed by a project and by a certificate is one row", () => {
  const rows = hostnameRows([host("a.example.com")], [cert("a.example.com", "valid"), cert("old.example.com", "valid")], "console.example.com");
  assert.deepEqual(rows.map(({ domain }) => domain).sort(), ["a.example.com", "console.example.com", "old.example.com"]);
  assert.equal(rows.find(({ domain }) => domain === "console.example.com")?.isConsole, true);
  assert.equal(rows.find(({ domain }) => domain === "old.example.com")?.host, null);
});

test("what needs a person comes first", () => {
  const rows = hostnameRows(
    [host("a.example.com"), host("b.example.com"), host("c.example.com", { service: "", containerPort: null }), host("d.example.com", { useSsl: false })],
    [cert("a.example.com", "valid"), cert("b.example.com", "missing"), cert("c.example.com", "valid"), cert("z.example.com", "expiring")], "");
  assert.deepEqual(rows.map(({ domain, state }) => [domain, state]), [
    ["c.example.com", "attention"], ["z.example.com", "attention"], ["b.example.com", "missing"], ["a.example.com", "ok"], ["d.example.com", "http"],
  ]);
  assert.deepEqual(certificateWork(rows), { renew: ["z.example.com"], issue: ["b.example.com"] });
});

test("the search reads the project as well as the hostname", () => {
  const [row] = hostnameRows([host("a.example.com", { projectName: "Billing" })], [cert("a.example.com", "valid")], "");
  assert.ok(row);
  assert.equal(matchesHostname(row, "all", "bill a.ex"), true);
  assert.equal(matchesHostname(row, "attention", ""), false);
  assert.equal(matchesHostname(row, "ok", "shopping"), false);
});
