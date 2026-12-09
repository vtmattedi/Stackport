import { isAlias, isMap, isNode, isScalar, isSeq, parseDocument, visit } from "yaml";

export interface PortRepair {
  service: string;
  containerPorts: number[];
}

export interface ComposePortRepair {
  content: string;
  changes: PortRepair[];
  note?: string;
}

function containerPort(value: string): number {
  const ports = value.replace(/\/tcp$/, "").split(":");
  if (ports.length > 2 || ports.some((port) => !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535)) return 0;
  return Number(ports.at(-1));
}

type SourceEdit = { start: number; end: number; text: string };

/** Edit scalar ranges in the authored file so comments, interpolation, indentation
 * and line endings outside the replaced scalars survive exactly. */
export function suggestComposePortRepair(content: string): ComposePortRepair {
  const unchanged = (note: string): ComposePortRepair => ({ content, changes: [], note });
  const doc = parseDocument(content);
  if (doc.errors.length || !isMap(doc.contents)) return unchanged("Fix the Compose YAML syntax before reviewing a repair.");
  const services = doc.contents.get("services", true);
  if (!isMap(services)) return unchanged("No services were found in the selected Compose file.");

  let usesSharedYaml = false;
  visit(doc, (_key, node) => {
    if (isAlias(node) || (isNode(node) && (node.anchor || node.tag))) usesSharedYaml = true;
  });
  if (doc.contents.has("include") || usesSharedYaml ||
      services.items.some(({ value }) => isMap(value) && (value.has("extends") || value.has("label_file")))) {
    return unchanged("Review Compose files that use includes, extends, label files, or shared YAML definitions manually.");
  }

  const edits: SourceEdit[] = [];
  const changes: PortRepair[] = [];
  for (const { key, value } of services.items) {
    if (!isScalar(key) || typeof key.value !== "string" || !isMap(value)) continue;
    const field = value.items.find(({ key: fieldKey }) => isScalar(fieldKey) && fieldKey.value === "ports");
    if (!field || !isScalar(field.key) || !field.key.range || !isSeq(field.value) || !field.value.items.length) continue;
    if (value.has("expose") || /[\r\n]/.test(content.slice(field.key.range[0], field.key.range[1]))) continue;

    const portEdits: (SourceEdit & { port: number })[] = [];
    for (const item of field.value.items) {
      if (!isScalar(item) || !item.range || !(typeof item.value === "string" || typeof item.value === "number")) break;
      // A block scalar's source range can consume the newline before the next YAML field.
      if (/[\r\n]/.test(content.slice(item.range[0], item.range[1]))) break;
      const port = containerPort(typeof item.value === "number" ? item.source ?? "" : item.value);
      if (!port || portEdits.some((edit) => edit.port === port)) break;
      portEdits.push({ port, start: item.range[0], end: item.range[1], text: JSON.stringify(String(port)) });
    }
    if (portEdits.length !== field.value.items.length) continue;
    edits.push({ start: field.key.range[0], end: field.key.range[1], text: "expose" }, ...portEdits);
    changes.push({ service: key.value, containerPorts: portEdits.map(({ port }) => port) });
  }

  if (!changes.length) return unchanged("No automatic fix is available. This repair supports single-line literal TCP port mappings on services without an existing expose list.");
  let patched = content;
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    patched = patched.slice(0, start) + text + patched.slice(end);
  }
  return { content: patched, changes };
}
