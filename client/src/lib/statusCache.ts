import type { LocalStatusReport } from "../api/types";

/**
 * The last status this browser received, kept so a reload shows what was known, and how old it is, instead of nothing. It holds what the
 * Projects page shows (names, states, counts) and is removed when the session ends.
 */

const KEY = "stackport:last-status";
/** Older than this says nothing useful about now. */
export const KEPT_MS = 30 * 60_000;

export interface SavedStatus { at: number; report: LocalStatusReport }

export function saveStatus(report: LocalStatusReport, at: number): void {
  try { localStorage.setItem(KEY, JSON.stringify({ at, report })); } catch { /* storage unavailable or full */ }
}

export function readStatus(now = Date.now()): SavedStatus | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as SavedStatus | null;
    if (!saved || typeof saved.at !== "number" || saved.at > now || now - saved.at > KEPT_MS) return null;
    return Array.isArray(saved.report?.projects) && Array.isArray(saved.report.alerts) ? saved : null;
  } catch { return null; }
}

export function forgetStatus(): void {
  try { localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
}
