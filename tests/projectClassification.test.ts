import assert from "node:assert/strict";
import { test } from "node:test";
import { ANY_FACET, deriveOrganization, EMPTY_ORGANIZATION_FILTERS, facetValue, statusOrganization } from "../client/src/lib/projectOrganization";

test("purpose, environment and tags can be combined independently of group membership", () => {
  const inventory = [
    { group: "Client X", classification: { purpose: "Client", environment: "Production", tags: ["Migration"] } },
    { group: "Client Y", classification: { purpose: "client", environment: "test", tags: ["migration"] } },
    { group: "Networking", classification: { purpose: "infra", environment: "production", tags: [] } },
    { group: "Monitoring", classification: { purpose: "infra", environment: "production", tags: ["alerts"] } },
    { group: null, classification: null },
  ].map((item, index) => statusOrganization({ ...item, id: index + 1, name: `Project ${index + 1}` }));
  const select = (purpose: string, environment: string, tags = "") => deriveOrganization(inventory, {
    filters: { ...EMPTY_ORGANIZATION_FILTERS, purpose: facetValue(purpose), environment: facetValue(environment), tags: tags ? { kind: "all", values: [tags] } : ANY_FACET },
  }).items.map(({ group }) => group);
  assert.deepEqual(select("client", ""), ["Client X", "Client Y"]);
  assert.deepEqual(select("", "production"), ["Client X", "Networking", "Monitoring"]);
  assert.deepEqual(select("infra", "production", "alerts"), ["Monitoring"]);
  assert.equal(select("", "").length, inventory.length);
});
