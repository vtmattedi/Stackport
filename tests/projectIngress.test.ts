import { legacyProjectInsert } from "./helpers/instances";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import Database from "better-sqlite3";
import { closeDatabase, initializeDatabase } from "../src/config/database";
import { validateCertificateMounts } from "../src/modules/deployments/compose/projectCertificates";
import { evaluateResolvedPolicy } from "../src/modules/deployments/compose/policy";
import { assertRouteDoesNotClaimCertificate } from "../src/modules/ingress/certificates/claims";
import { certificateRestoreSuggestions, commitCertificatePublication, createProjectCertificate, listProjectCertificates, markCertificateRemoving, parseCertificateConsumers, parseCertificateSuggestions, projectCertificateDeploymentPending, updateCertificateConsumers } from "../src/modules/ingress/certificates/projectExports";
import { proxyAddressPool, renderTcpProxy, safeProxyPeer } from "../src/modules/ingress/proxyProtocol";
import { insertTcpExposure } from "../src/modules/ingress/tcp";

const db = initializeDatabase();
after(closeDatabase);

test("isolated network ownership is required in warning-mode projects", () => {
  const options = { projectId: 7, enforced: false, projectDir: "/app/repos/7-mail" };
  const evaluate = (name: string, external: boolean) => evaluateResolvedPolicy({
    ok: true, doc: { name: "7-mail", networks: { [name]: { external, name } } },
  }, options);
  assert.equal(evaluate("stackport-iso-8", true).ok, false);
  assert.equal(evaluate("stackport-iso-7", false).ok, false);
  assert.equal(evaluate("stackport-iso-7", true).ok, true);
  assert.equal(evaluate("existing-network", true).ok, true);
  const namespace = (networkMode: string) => evaluateResolvedPolicy({
    ok: true, doc: { services: { mail: { network_mode: networkMode }, peer: {} } },
  }, options);
  assert.equal(namespace("container:foreign-container").ok, false);
  assert.equal(namespace("stackport-iso-8").ok, false);
  assert.equal(namespace("service:peer").ok, true);
});

test("isolated proxy addresses are outside the dynamic range", () => {
  const pool = proxyAddressPool("10.212.0.32/27");
  assert.equal(pool.dynamicRange, "10.212.0.32/28");
  assert.equal(pool.reserved[0], "10.212.0.48");
  assert.equal(pool.reserved.at(-1), "10.212.0.62");
  assert.equal(new Set(pool.reserved).size, 15);
});

test("the public listener supplies client metadata using the selected upstream protocol", () => {
  for (const version of ["v1", "v2"] as const) {
    const config = renderTcpProxy("iso10-mail", 25, version);
    assert.doesNotMatch(config, /accept-proxy/);
    assert.match(config, version === "v1" ? /send-proxy\n$/ : /send-proxy-v2\n$/);
    assert.match(config, /resolvers docker resolve-prefer ipv4 init-addr none/);
  }
  assert.throws(() => renderTcpProxy("target\naccept-proxy", 25, "v1"), /Invalid TCP proxy target/);
  assert.equal(safeProxyPeer(["NET_ADMIN"], ["ALL"]), false);
  assert.equal(safeProxyPeer([], []), false);
  assert.equal(safeProxyPeer([], ["CAP_NET_RAW"]), true);
});

test("legacy TCP inserts stay plain and the database protects PROXY reservations", () => {
  const project = Number(legacyProjectInsert(db, "INSERT INTO projects(name, source_type, ingress_isolated, compose_policy_enforced) VALUES ('TCP cover', 'upload', 1, 1)").run().lastInsertRowid);
  const legacy = insertTcpExposure(project, 25251, "mail", 25);
  assert.equal(legacy.proxyProtocol, "off");
  assert.equal(legacy.proxyAddress, null);
  const first = insertTcpExposure(project, 25252, "mail", 25, "v1", ["10.212.0.48", "10.212.0.49"]);
  const second = insertTcpExposure(project, 25253, "mail", 25, "v2", ["10.212.0.48", "10.212.0.49"]);
  assert.equal(first.proxyAddress, "10.212.0.48");
  assert.equal(second.proxyAddress, "10.212.0.49");
  assert.equal(second.backendTrust, "unverified");
  assert.throws(() => db.prepare("UPDATE project_instances SET ingress_isolated = 0 WHERE id = ?").run(project), /network boundary/);
  assert.throws(() => db.prepare("UPDATE project_instances SET network_group = 'other' WHERE id = ?").run(project), /network boundary/);
});

test("project certificate claims and restore suggestions require a separately authorized binding", () => {
  const owner = Number(legacyProjectInsert(db, "INSERT INTO projects(name, source_type) VALUES ('certificate owner', 'upload')").run().lastInsertRowid);
  const other = Number(legacyProjectInsert(db, "INSERT INTO projects(name, source_type) VALUES ('other project', 'upload')").run().lastInsertRowid);
  const consumers = parseCertificateConsumers([{ service: "mail", target: "/run/tls/project", gid: 2000 }]);
  const suggestions = parseCertificateSuggestions([{ hostname: "mail.example.test", consumers }]);
  db.prepare("UPDATE project_instances SET certificate_restore_suggestions = ? WHERE id = ?").run(JSON.stringify(suggestions), owner);
  assert.deepEqual(certificateRestoreSuggestions(owner), suggestions);
  const binding = createProjectCertificate(owner, "MAIL.example.test", consumers);
  assert.equal(binding.hostname, "mail.example.test");
  assert.equal(binding.fingerprint, null);
  assert.deepEqual(certificateRestoreSuggestions(owner), []);
  assert.throws(() => createProjectCertificate(other, binding.hostname, consumers), /already has a managed certificate/);
  assert.throws(() => assertRouteDoesNotClaimCertificate(db, binding.hostname, other), /another project/);
  assert.doesNotThrow(() => assertRouteDoesNotClaimCertificate(db, binding.hostname, owner));
  assert.throws(() => db.prepare("INSERT INTO project_domains(instance_id, domain) VALUES (?, ?)").run(other, binding.hostname), /another project certificate/);
});

test("export mounts cannot shadow existing service paths or another certificate", () => {
  const consumer = { service: "mail", target: "/run/tls/project", gid: 1000 };
  assert.doesNotThrow(() => validateCertificateMounts({ services: { mail: {} } }, [consumer]));
  assert.throws(() => validateCertificateMounts({ services: { mail: { volumes: [{ target: "/run/tls" }] } } }, [consumer]), /conflicts with another mount/);
  assert.throws(() => validateCertificateMounts({ services: { mail: {} } }, [consumer, consumer]), /conflicts with another mount/);
  assert.throws(() => validateCertificateMounts({ services: { mail: {}, worker: { volumes_from: ["mail:ro"] } } }, [consumer]), /would inherit/);
  assert.throws(() => parseCertificateConsumers([{ ...consumer, target: "/run/tls/../tls/project" }]), /dedicated absolute/);
});

test("a consumer edit or removal invalidates an in-flight certificate publication", () => {
  const owner = Number(legacyProjectInsert(db, "INSERT INTO projects(name, source_type) VALUES ('certificate revision', 'upload')").run().lastInsertRowid);
  const old = createProjectCertificate(owner, "revision.example.test", [{ service: "mail", target: "/run/tls/project", gid: 1000 }]);
  assert.equal(projectCertificateDeploymentPending(owner), true);
  let swaps = 0;
  updateCertificateConsumers(old, [{ service: "mail", target: "/run/tls/new", gid: 1000 }]);
  assert.equal(commitCertificatePublication(old, () => { swaps++; }), false);
  const current = listProjectCertificates(owner)[0];
  const secondConnection = new Database(db.name, { timeout: 0 });
  try {
    assert.equal(commitCertificatePublication(current, () => {
      assert.throws(() => secondConnection.prepare("UPDATE project_certificates SET removing = 1 WHERE id = ?").run(current.id), /database is locked/);
      swaps++;
    }), true);
  } finally { secondConnection.close(); }
  markCertificateRemoving(current);
  assert.equal(commitCertificatePublication(current, () => { swaps++; }), false);
  assert.equal(swaps, 1);
});
