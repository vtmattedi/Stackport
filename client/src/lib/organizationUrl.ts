import {
  EMPTY_ORGANIZATION_FILTERS, facetValue, GROUP_BY_OPTIONS, MISSING_FACET, normalizeOrganizationLabel,
  ORGANIZATION_DIMENSIONS, type GroupBy, type OrganizationFilters,
} from "./projectOrganization";

export const ORGANIZATION_FILTER_PARAMS = ["q", "group", "purpose", "environment", "tag", "missing"] as const;

export function parseGroupBy(value: string | null): GroupBy | undefined {
  return GROUP_BY_OPTIONS.find((option) => option.value === value)?.value;
}

export function readOrganizationFilters(params: URLSearchParams): OrganizationFilters {
  const missing = new Set(params.getAll("missing"));
  const tags = [...new Set(params.getAll("tag").map(normalizeOrganizationLabel).filter(Boolean))];
  const filters: OrganizationFilters = {
    ...EMPTY_ORGANIZATION_FILTERS,
    query: params.get("q") ?? "",
    tags: missing.has("tags") ? MISSING_FACET : tags.length ? { kind: "all", values: tags } : EMPTY_ORGANIZATION_FILTERS.tags,
  };
  for (const dimension of ORGANIZATION_DIMENSIONS) {
    const label = params.get(dimension) ?? "";
    filters[dimension] = missing.has(dimension) ? MISSING_FACET : facetValue(dimension === "group" ? label : normalizeOrganizationLabel(label));
  }
  return filters;
}

export function writeOrganizationFilters(params: URLSearchParams, filters: OrganizationFilters): void {
  for (const key of ORGANIZATION_FILTER_PARAMS) params.delete(key);
  if (filters.query) params.set("q", filters.query);
  for (const dimension of ORGANIZATION_DIMENSIONS) {
    const facet = filters[dimension];
    if (facet.kind === "missing") params.append("missing", dimension);
    if (facet.kind === "value") params.set(dimension, facet.value);
  }
  if (filters.tags.kind === "missing") params.append("missing", "tags");
  if (filters.tags.kind === "all") for (const tag of filters.tags.values) params.append("tag", tag);
}

export function organizationHref(path: string, groupBy: GroupBy, filters: OrganizationFilters): string {
  const params = new URLSearchParams({ groupBy });
  writeOrganizationFilters(params, filters);
  return `${path}?${params}`;
}
