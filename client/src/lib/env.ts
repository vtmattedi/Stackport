import type { EnvVariable } from "../api/types";

export const EMPTY_VARIABLE: EnvVariable = { key: "", value: "" };
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function normalizeEnvRelativePath(input: string): string | null {
  const trimmed = input.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!trimmed || trimmed.length > 240) return null;
  const parts = trimmed.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
  if (!trimmed.endsWith(".env")) return null;
  return trimmed;
}

export function parseEnvText(text: string): EnvVariable[] {
  const values = new Map<string, string>();

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const cleaned = line.startsWith("export ") ? line.slice(7).trim() : line;
    const equalsIndex = cleaned.indexOf("=");
    if (equalsIndex <= 0) continue;

    const key = cleaned.slice(0, equalsIndex).trim();
    if (!ENV_KEY_RE.test(key)) continue;

    let value = cleaned.slice(equalsIndex + 1).trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values.set(key, value);
  }

  return Array.from(values, ([key, value]) => ({ key, value }));
}

/** Adds variables to a list, replacing the value of a name that is already there. Empty rows are dropped. */
export function mergeVariables(current: readonly EnvVariable[], added: readonly EnvVariable[]): { variables: EnvVariable[]; added: number; replaced: number } {
  const variables = current.filter((item) => item.key.trim() || item.value).map((item) => ({ ...item, key: item.key.trim() }));
  const at = new Map(variables.map((item, index) => [item.key, index]));
  let replaced = 0;
  for (const item of added) {
    const index = at.get(item.key);
    if (index === undefined) { at.set(item.key, variables.length); variables.push({ ...item }); }
    else { variables[index] = { ...item }; replaced++; }
  }
  return { variables, added: added.length - replaced, replaced };
}

/** Names used more than once, or that no shell would accept. */
export function variableProblem(variables: readonly EnvVariable[]): string | null {
  const names = variables.map((item) => item.key.trim()).filter(Boolean);
  if (variables.some((item) => !item.key.trim() && item.value)) return "Give every value a name.";
  const wrong = names.find((name) => !ENV_KEY_RE.test(name));
  if (wrong) return `${wrong} is not a valid name. Use letters, digits and _, not starting with a digit.`;
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  return twice ? `${twice} is there twice.` : null;
}
