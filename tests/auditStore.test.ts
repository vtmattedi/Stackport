import assert from "node:assert/strict";
import { test } from "node:test";
import { pushAuditEntry, queryAuditEntries } from "../src/shared/auditStore";

test("audit search joins public record fields and keeps existing time and field filters", () => {
  pushAuditEntry({ ts: "2026-01-01T12:00:00Z", actor: "Owner", action: "project.deploy", target: "Example API", result: "ok" });
  pushAuditEntry({ ts: "2026-01-02T12:00:00Z", actor: "Owner", action: "project.deploy", target: "Example worker", result: "fail" });
  pushAuditEntry({ ts: "2026-01-03T12:00:00Z", actor: "System", action: "host.reboot-request", target: "-", result: "ok", meta: { detail: "example fixture private text" } });

  const deploys = queryAuditEntries({ q: " OWNER    EXAMPLE deploy ", page: 2, pageSize: 1 });
  assert.equal(deploys.total, 2);
  assert.equal(deploys.page, 2);
  assert.deepEqual(deploys.entries.map(({ target }) => target), ["Example API"]);
  assert.equal(queryAuditEntries({ q: "fixture private" }).total, 0);
  assert.equal(queryAuditEntries({ q: "example", from: "2026-01-02T00:00:00Z", actor: "owner", action: "deploy" }).total, 1);
  assert.equal(queryAuditEntries({ q: "example", target: "API" }).total, 1);
});
