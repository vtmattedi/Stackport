/** Matching for the search box (Ctrl K). Plain functions, so the ranking can be tested. */

export interface Searchable {
  label: string;
  /** Names that should rank as if they were the label. */
  aliases?: readonly string[];
  /** Words that should find it, but below anything named that way. */
  keywords?: string;
  /** Moves equally good matches: a project before the pages about it. */
  boost?: number;
}

export const normalizeSearch = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/\s+/g, " ");
const words = (text: string) => normalizeSearch(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * How well something matches, or null when it does not. Every word typed has to start a
 * word of the item, or appear inside its name; letters scattered through a longer text
 * never count, so "backup" does not find "public TCP".
 */
export function searchScore(item: Searchable, query: string): number | null {
  const q = normalizeSearch(query);
  if (!q) return item.boost ?? 0;
  const boost = item.boost ?? 0;
  const names = [item.label, ...(item.aliases ?? [])].map(normalizeSearch);
  if (names[0] === q) return 100 + boost;
  if (names.includes(q)) return 90 + boost;
  if (names[0]!.startsWith(q)) return 80 + boost;
  if (names.some((name) => name.startsWith(q))) return 70 + boost;

  const typed = words(q);
  if (typed.length === 0) return null;
  const nameWords = names.flatMap(words);
  const otherWords = words(item.keywords ?? "");
  let total = 0;
  for (const word of typed) {
    if (nameWords.includes(word)) total += 60;
    else if (nameWords.some((candidate) => candidate.startsWith(word))) total += 50;
    else if (word.length >= 3 && names.some((name) => name.includes(word))) total += 35;
    else if (otherWords.some((candidate) => candidate.startsWith(word))) total += 20;
    else return null;
  }
  return total / typed.length + boost;
}
