import { createContext, useCallback, useContext, useEffect, useRef, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ProjectView } from "../../../api/types";
import { queryKeys } from "../../../lib/queryKeys";

/** One form's unsaved edits. Every form on the page is saved together, from one bar. */
export interface SettingsDraft {
  changed: boolean;
  /** Why it cannot be saved as it is. */
  problem?: string | null;
  save: () => Promise<void>;
  discard: () => void;
}
export type DraftRef = RefObject<SettingsDraft>;

export const SettingsDraftsContext = createContext<(id: string, draft: DraftRef | null) => void>(() => undefined);

/** Shows a saved project as the server stored it, which can differ from what was typed, so its form can let go of the edits. */
export function useStoreProject(): (project: ProjectView) => void {
  const queries = useQueryClient();
  return useCallback((project) => queries.setQueryData<ProjectView[]>(queryKeys.projects, (all) => all?.map((item) => (item.id === project.id ? project : item))), [queries]);
}

/** Hands a form's edits to the page's save bar. `id` is unique on the page. */
export function useSettingsDraft(id: string, draft: SettingsDraft) {
  const register = useContext(SettingsDraftsContext);
  const latest = useRef(draft);
  useEffect(() => { latest.current = draft; });
  useEffect(() => {
    if (!draft.changed) return;
    register(id, latest);
    return () => register(id, null);
  }, [id, draft.changed, register]);
}
