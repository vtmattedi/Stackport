export type LogLevel = "error" | "warn" | null;

export interface LogLine {
  id: number;
  service: string;
  /** ISO time from Docker, or null for a line that came without one. */
  at: string | null;
  text: string;
  level: LogLevel;
}

const TIMESTAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)) ?/;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const ERROR = /\b(error|fatal|panic|exception|unhandled|traceback|critical)\b/i;
const WARN = /\bwarn(ing)?\b/i;
const NO_ERROR = /\b(0|no) errors?\b/i;

export function logLevel(text: string): LogLevel {
  if (ERROR.test(text) && !NO_ERROR.test(text)) return "error";
  return WARN.test(text) ? "warn" : null;
}

/**
 * Splits a container's output into lines. Chunks arrive cut anywhere, so the last, unfinished line is
 * kept until the rest of it comes.
 */
export function createLogReader(service: string, nextId: () => number) {
  let rest = "";
  return (chunk: string): LogLine[] => {
    const parts = (rest + chunk).split("\n");
    rest = parts.pop() ?? "";
    return parts.map((raw) => {
      const line = raw.replace(/\r$/, "").replace(ANSI, "");
      const at = TIMESTAMP.exec(line);
      const text = at ? line.slice(at[0].length) : line;
      return { id: nextId(), service, at: at?.[1] ?? null, text, level: logLevel(text) };
    });
  };
}

/** Adds lines in time order. New lines nearly always belong at the end, so only a late one is moved. */
export function appendLogLines(current: LogLine[], added: LogLine[], limit: number): LogLine[] {
  if (added.length === 0) return current;
  const all = [...current, ...added];
  const late = current.length > 0 && added.some((line) => line.at !== null && (current[current.length - 1].at ?? "") > line.at);
  const unordered = late || added.some((line, index) => index > 0 && line.at !== null && (added[index - 1].at ?? "") > line.at);
  if (unordered) all.sort((a, b) => (a.at && b.at ? a.at.localeCompare(b.at) : 0) || a.id - b.id);
  return all.length > limit ? all.slice(all.length - limit) : all;
}
