import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deriveOrganization, EMPTY_ORGANIZATION_FILTERS, facetValue, inventoryOrganization, MISSING_FACET,
  statusOrganization, summarizeOrganization,
} from "../client/src/lib/projectOrganization";
import { organizationHref, parseGroupBy, readOrganizationFilters } from "../client/src/lib/organizationUrl";

const inventory = [
  { id: 1, name: "Customer portal", groupName: "Client A", classification: { purpose: "Client", environment: " Production ", tags: ["WEB", "on-call"] }, domains: [{ domain: "portal.example.test" }] },
  { id: 2, name: "Customer API", groupName: "client a", classification: { purpose: " client ", environment: "Test", tags: ["web"] } },
  { id: 3, name: "Jellyfin", groupName: "Personal", classification: { purpose: "Personal", environment: "production", tags: ["media", "On-Call"] } },
  { id: 4, name: "Experiment", groupName: null, classification: null },
  { id: 5, name: "Named group", groupName: "Ungrouped", classification: { purpose: "No purpose", environment: null, tags: [] } },
].map(inventoryOrganization);

test("organization keeps access groups exact and reserves a distinct key for missing metadata", () => {
  const { sections } = deriveOrganization(inventory, { groupBy: "group" });
  assert.deepEqual(sections.map((group) => group.value), ["Client A", "client a", "Personal", "Ungrouped", null]);
  assert.equal(new Set(sections.map((group) => group.key)).size, 5);
  assert.deepEqual(sections.at(-1)?.items.map(({ project }) => project.id), [4]);
  const result = deriveOrganization(inventory, {
    groupBy: "group", filters: { ...EMPTY_ORGANIZATION_FILTERS, group: facetValue("client a") },
  });
  assert.deepEqual(result.items.map(({ project }) => project.id), [2]);
});

test("descriptive dimensions group trimmed case variants with deterministic labels", () => {
  const groupBy = "purpose";
  const context = deriveOrganization(inventory, { groupBy });
  const reversed = deriveOrganization([...inventory].reverse(), { groupBy });
  assert.deepEqual(context.sections.map(({ value, label, key }) => [value, label, key]), reversed.sections.map(({ value, label, key }) => [value, label, key]));
  assert.deepEqual(context.sections[0]?.items.map(({ project }) => project.id), [1, 2]);
  assert.equal(context.sections[0]?.label, "Client");
  assert.equal(context.sections.at(-1)?.value, null);
  const environment = deriveOrganization(inventory, { groupBy: "environment" });
  assert.deepEqual(environment.sections[0]?.items.map(({ project }) => project.id), [1, 3]);
  assert.notEqual(environment.sections[0]?.key, context.sections[0]?.key);
  assert.equal(inventory[0].project.classification?.environment, " Production ");
});

test("scope, search and all selected tags compose and count visible projects", () => {
  const result = deriveOrganization(inventory, {
    scope: new Set([1, 2, 3]), groupBy: "none",
    filters: {
      ...EMPTY_ORGANIZATION_FILTERS, query: "portal.example", purpose: facetValue("client"),
      tags: { kind: "all", values: [" WEB ", "on-call"] },
    },
  });
  assert.equal(result.inventoryTotal, 5);
  assert.equal(result.scopedTotal, 3);
  assert.deepEqual(result.items.map(({ project }) => project.id), [1]);
  assert.equal(result.sections[0].label, "All projects");
  assert.deepEqual(result.facets.tags.map(({ value }) => value), ["media", "on-call", "web"]);
  const noTags = deriveOrganization(inventory, { filters: {
    ...EMPTY_ORGANIZATION_FILTERS, tags: MISSING_FACET, purpose: MISSING_FACET,
  } });
  assert.deepEqual(noTags.items.map(({ project }) => project.id), [4]);
  const unknownScope = deriveOrganization(inventory, { scope: new Set([100]) });
  assert.equal(unknownScope.items.length, 0);
});

test("Home inventory uses the same organization keys and joins live observations by project ID", () => {
  const projects = inventory.map(({ project, group }) => statusOrganization({ ...project, group }));
  const { sections } = deriveOrganization(projects, { groupBy: "environment" });
  const production = sections.find(({ value }) => value === "production")!;
  assert.deepEqual(production.items.map(({ project }) => project.id), [1, 3]);
  assert.deepEqual(summarizeOrganization(production.items, new Map([
    [3, { state: "ready", needsAttention: false }],
    [2, { state: "down", needsAttention: true }],
  ])), { ready: 1, attention: 0, unconfirmed: 1 });
  assert.deepEqual(summarizeOrganization(production.items, new Map([
    [1, { state: "down", needsAttention: true }],
    [3, { state: "unknown", needsAttention: false }],
  ])), { ready: 0, attention: 1, unconfirmed: 1 });
});

test("organization links round-trip group identity, missing facets and repeated tags", () => {
  const url = new URL(organizationHref("/projects", "environment", {
    ...EMPTY_ORGANIZATION_FILTERS, group: facetValue("client a"), environment: MISSING_FACET,
    tags: { kind: "all", values: ["WEB", " On-call ", "web"] },
  }), "https://console.example.test");
  assert.equal(parseGroupBy(url.searchParams.get("groupBy")), "environment");
  assert.deepEqual(readOrganizationFilters(url.searchParams), {
    ...EMPTY_ORGANIZATION_FILTERS, group: facetValue("client a"), environment: MISSING_FACET,
    tags: { kind: "all", values: ["web", "on-call"] },
  });
  const legacy = readOrganizationFilters(new URLSearchParams("group=Ungrouped&purpose=Client&tag=WEB"));
  assert.deepEqual(legacy.group, facetValue("Ungrouped"));
  assert.deepEqual(legacy.purpose, facetValue("client"));
  assert.deepEqual(readOrganizationFilters(new URLSearchParams("missing=tags&tag=web")).tags, MISSING_FACET);
  assert.equal(parseGroupBy("tags"), undefined);
});
