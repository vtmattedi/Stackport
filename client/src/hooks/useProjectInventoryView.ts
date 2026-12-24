import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { useLocalStorageState } from "./useLocalStorageState";
import { ORGANIZATION_FILTER_PARAMS, parseGroupBy, readOrganizationFilters, writeOrganizationFilters } from "../lib/organizationUrl";
import { EMPTY_ORGANIZATION_FILTERS, type GroupBy, type OrganizationFilters } from "../lib/projectOrganization";

const EMPTY_IDS: string[] = [];

/** Each console origin has one administrator. Remote inventories use their own preference key.
 *  Without `keepScope`, only the address limits the list to some projects; nothing is remembered. */
export function useProjectInventoryView(preferenceKey = "projects", { keepScope = true } = {}) {
  const [params, setParams] = useSearchParams();
  const [savedGroupBy, saveGroupBy] = useLocalStorageState<GroupBy>(`${preferenceKey}-group-by`, "group");
  const [savedScope, saveScope] = useLocalStorageState<string[]>(`${preferenceKey}-scope`, EMPTY_IDS);
  const [savedCollapsed, saveCollapsed] = useLocalStorageState<string[]>(`${preferenceKey}-collapsed-sections`, EMPTY_IDS);
  const groupBy = parseGroupBy(params.get("groupBy")) ?? parseGroupBy(savedGroupBy) ?? "group";
  const filters = useMemo(() => readOrganizationFilters(params), [params]);
  const hasScopeOverride = params.has("project") || ORGANIZATION_FILTER_PARAMS.some((key) => params.has(key));
  const scope = useMemo(() => hasScopeOverride ? params.getAll("project").filter(Boolean) : keepScope && Array.isArray(savedScope) ? savedScope : EMPTY_IDS,
    [hasScopeOverride, params, savedScope, keepScope]);
  const scopeIds = useMemo(() => new Set(scope.map((id) => /^\d+$/.test(id) ? Number(id) : -1)), [scope]);
  const collapsed = useMemo(() => new Set(Array.isArray(savedCollapsed) ? savedCollapsed : EMPTY_IDS), [savedCollapsed]);

  function update(change: (next: URLSearchParams) => void, replace = false) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (!hasScopeOverride) for (const id of scope) next.append("project", id);
      change(next);
      return next;
    }, { replace });
  }

  function setGroupBy(next: GroupBy) {
    saveGroupBy(next);
    update((params) => params.set("groupBy", next));
  }

  function toggleSection(key: string) {
    saveCollapsed((current) => {
      const set = new Set(Array.isArray(current) ? current : EMPTY_IDS);
      if (set.has(key)) set.delete(key); else set.add(key);
      return [...set];
    });
  }

  function setFilters(next: OrganizationFilters, replace = false) {
    update((params) => writeOrganizationFilters(params, next), replace);
  }

  function changeScope(ids: string[]) {
    saveScope(ids);
    update((params) => {
      params.delete("project");
      for (const id of ids) params.append("project", id);
      if (ids.length === 0) params.append("project", "");
    });
  }

  function clearFilters() {
    saveScope([]);
    update((params) => {
      params.delete("project");
      writeOrganizationFilters(params, EMPTY_ORGANIZATION_FILTERS);
    });
  }

  return { groupBy, setGroupBy, scope, scopeIds, changeScope, filters, setFilters, clearFilters, collapsed, toggleSection };
}
