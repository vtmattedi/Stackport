import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesClassification } from "../client/src/lib/projectClassification";

test("purpose, environment and tags can be combined independently of group membership", () => {
  const inventory = [
    { group: "Client X", classification: { purpose: "Client", environment: "Production", tags: ["Migration"] } },
    { group: "Client Y", classification: { purpose: "client", environment: "test", tags: ["migration"] } },
    { group: "Networking", classification: { purpose: "infra", environment: "production", tags: [] } },
    { group: "Monitoring", classification: { purpose: "infra", environment: "production", tags: ["alerts"] } },
    { group: null, classification: null },
  ];
  const select = (purpose: string, environment: string, tags = "") => inventory
    .filter(project => matchesClassification(project.classification, { purpose, environment, tags })).map(project => project.group);
  assert.deepEqual(select("client", ""), ["Client X", "Client Y"]);
  assert.deepEqual(select("", "production"), ["Client X", "Networking", "Monitoring"]);
  assert.deepEqual(select("infra", "production", "alerts"), ["Monitoring"]);
  assert.equal(select("", "").length, inventory.length);
});
