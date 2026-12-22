import type { ProjectClassification } from "../api/types";
import type { ProjectStatusKind } from "./projectStatus";

export const ORGANIZATION_DIMENSIONS = ["group", "purpose", "environment"] as const;
export type OrganizationDimension = typeof ORGANIZATION_DIMENSIONS[number];
export type GroupBy = OrganizationDimension | "none";

export type Facet = { kind: "any" } | { kind: "missing" } | { kind: "value"; value: string };
export type TagFacet = { kind: "any" } | { kind: "missing" } | { kind: "all"; values: readonly string[] };
export type OrganizationFilters = Record<OrganizationDimension, Facet> & { query: string; tags: TagFacet };
export interface OrganizationOption { value: string; label: string }
export type OrganizationFacets = Record<OrganizationDimension | "tags", OrganizationOption[]>;

export const ANY_FACET = { kind: "any" } as const;
export const MISSING_FACET = { kind: "missing" } as const;
export const EMPTY_ORGANIZATION_FILTERS: OrganizationFilters = {
  query: "", group: ANY_FACET, purpose: ANY_FACET, environment: ANY_FACET, tags: ANY_FACET,
};
export const MISSING_ORGANIZATION_LABEL: Record<OrganizationDimension, string> = {
  group: "Ungrouped", purpose: "No purpose", environment: "No environment",
};
export const GROUP_BY_OPTIONS: { value: GroupBy; label: string }[] = [
  { value: "group", label: "Group" },
  { value: "purpose", label: "Purpose" },
  { value: "environment", label: "Environment" },
  { value: "none", label: "None" },
];

interface OrganizationProject {
  id: number;
  name: string;
  classification?: ProjectClassification | null;
  /** Every environment the project has an instance in. When absent, the classification's environment is the only one. */
  environments?: readonly string[];
  githubRepo?: string | null;
  domains?: readonly { domain: string }[];
}

export type OrganizationItem<T extends OrganizationProject> = { project: T; group: string | null };

export function inventoryOrganization<T extends OrganizationProject & { groupName: string | null }>(project: T): OrganizationItem<T> {
  return { project, group: project.groupName };
}

export function statusOrganization<T extends OrganizationProject & { group?: string | null }>(project: T): OrganizationItem<T> {
  return { project, group: project.group ?? null };
}

export function normalizeOrganizationLabel(value: string): string {
  return value.trim().toLowerCase();
}

export function facetValue(value: string): Facet {
  return value ? { kind: "value", value } : ANY_FACET;
}

/** Group is the exact access-group name. Descriptive metadata is matched by its normalized label. */
function dimensionKey(dimension: OrganizationDimension, value: string): string {
  return dimension === "group" ? value : normalizeOrganizationLabel(value);
}

function itemLabels(item: OrganizationItem<OrganizationProject>, dimension: OrganizationDimension): string[] {
  if (dimension === "group") return item.group ? [item.group] : [];
  if (dimension === "environment" && item.project.environments) return item.project.environments.map((value) => value.trim()).filter(Boolean);
  const value = item.project.classification?.[dimension]?.trim();
  return value ? [value] : [];
}

/** The label a project is grouped under: its first (for environment, the primary instance's). */
function itemLabel(item: OrganizationItem<OrganizationProject>, dimension: OrganizationDimension): string | null {
  return itemLabels(item, dimension)[0] ?? null;
}

/** Choose a stable spelling for equivalent labels, independent of array and API response order. */
function compareLabels(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: "base" }) || (a < b ? -1 : a > b ? 1 : 0);
}

function collectOptions(values: Iterable<string>, keyFor: (value: string) => string) {
  const labels = new Map<string, string>();
  for (const value of values) {
    const key = keyFor(value);
    const previous = labels.get(key);
    if (previous === undefined || compareLabels(value, previous) < 0) labels.set(key, value);
  }
  return [...labels].map(([value, label]) => ({ value, label })).sort((a, b) => compareLabels(a.label, b.label));
}

function matchesFacet(item: OrganizationItem<OrganizationProject>, dimension: OrganizationDimension, facet: Facet): boolean {
  if (facet.kind === "any") return true;
  const values = itemLabels(item, dimension);
  if (facet.kind === "missing") return values.length === 0;
  return values.some((value) => dimensionKey(dimension, value) === dimensionKey(dimension, facet.value));
}

export interface OrganizationSection<T extends OrganizationProject> {
  key: string;
  value: string | null;
  label: string;
  items: OrganizationItem<T>[];
}

export function deriveOrganization<T extends OrganizationProject>(
  inventory: readonly OrganizationItem<T>[],
  { filters = EMPTY_ORGANIZATION_FILTERS, groupBy = "none", scope }: {
    filters?: OrganizationFilters;
    groupBy?: GroupBy;
    scope?: ReadonlySet<number>;
  } = {},
) {
  const scoped = scope?.size ? inventory.filter(({ project }) => scope.has(project.id)) : inventory;
  const facets: OrganizationFacets = {
    group: collectOptions(scoped.flatMap((item) => item.group ?? []), (value) => value),
    purpose: collectOptions(scoped.flatMap((item) => itemLabels(item, "purpose")), normalizeOrganizationLabel),
    environment: collectOptions(scoped.flatMap((item) => itemLabels(item, "environment")), normalizeOrganizationLabel),
    tags: collectOptions(scoped.flatMap(({ project }) => (project.classification?.tags ?? []).map((tag) => tag.trim()).filter(Boolean)), normalizeOrganizationLabel),
  };
  const needle = normalizeOrganizationLabel(filters.query);
  const wantedTags = filters.tags.kind === "all" ? filters.tags.values.map(normalizeOrganizationLabel) : [];
  const items = scoped.filter((item) => {
    if (!ORGANIZATION_DIMENSIONS.every((dimension) => matchesFacet(item, dimension, filters[dimension]))) return false;
    const { project, group } = item;
    const tags = project.classification?.tags ?? [];
    if (filters.tags.kind === "missing" && tags.length > 0) return false;
    if (wantedTags.length) {
      const present = new Set(tags.map(normalizeOrganizationLabel));
      if (!wantedTags.every((tag) => present.has(tag))) return false;
    }
    return !needle || [project.name, project.githubRepo, group, project.classification?.purpose, ...itemLabels(item, "environment"), ...tags,
      ...(project.domains ?? []).map(({ domain }) => domain)].some((label) => label && normalizeOrganizationLabel(label).includes(needle));
  });

  const byValue = new Map<string | null, OrganizationItem<T>[]>();
  for (const item of items) {
    const label = groupBy === "none" ? null : itemLabel(item, groupBy);
    const value = label === null || groupBy === "none" ? null : dimensionKey(groupBy, label);
    const section = byValue.get(value);
    if (section) section.push(item);
    else byValue.set(value, [item]);
  }
  const labels = new Map<string, string>(groupBy === "none" ? [] : facets[groupBy].map(({ value, label }) => [value, label]));
  const sections: OrganizationSection<T>[] = [...byValue].map(([value, section]) => ({
    key: JSON.stringify([groupBy, value]),
    value,
    label: groupBy === "none" ? "All projects" : value === null ? MISSING_ORGANIZATION_LABEL[groupBy] : labels.get(value) ?? value,
    items: section,
  })).sort((a, b) => Number(a.value === null) - Number(b.value === null) || compareLabels(a.label, b.label));

  return { items, sections, facets, inventoryTotal: inventory.length, scopedTotal: scoped.length };
}

export function summarizeOrganization(
  items: readonly OrganizationItem<OrganizationProject>[],
  signals: ReadonlyMap<number, { state: ProjectStatusKind; needsAttention: boolean }>,
) {
  let ready = 0;
  let attention = 0;
  let unconfirmed = 0;
  for (const { project } of items) {
    const signal = signals.get(project.id);
    if (signal?.state === "ready") ready++;
    if (!signal || signal.state === "unknown") unconfirmed++;
    if (signal?.needsAttention) attention++;
  }
  return { ready, attention, unconfirmed };
}
