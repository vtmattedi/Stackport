import { createContext, useContext, useEffect, useRef, type RefObject } from "react";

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
