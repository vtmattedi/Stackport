import type { ProjectClassification } from "../api/types";

export type ClassificationDraft = { purpose: string; environment: string; tags: string };
export const emptyClassification: ClassificationDraft = { purpose: "", environment: "", tags: "" };

export const MAX_CLASSIFICATION_LABEL = 64;
export const MAX_CLASSIFICATION_TAGS = 20;

export function splitTags(value: string): string[] {
  return value.split(/[,\r\n]+/).map((tag) => tag.trim()).filter(Boolean);
}

export function classificationLabelError(value: string): string | undefined {
  if (value.trim().length > MAX_CLASSIFICATION_LABEL) return "Use 64 characters or fewer.";
  if (Array.from(value.trim()).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return "Remove control characters.";
  return undefined;
}

export function classificationDraft(value?: ProjectClassification | null): ClassificationDraft {
  return { purpose: value?.purpose ?? "", environment: value?.environment ?? "", tags: value?.tags.join(", ") ?? "" };
}

export function classificationValue(value: ClassificationDraft): ProjectClassification | null {
  const purpose = value.purpose.trim() || null;
  const environment = value.environment.trim() || null;
  const tags = splitTags(value.tags);
  return purpose || environment || tags.length ? { purpose, environment, tags } : null;
}

/** The server sorts tags and drops repeated ones, so their order is not a change. */
const tagSet = (value: ProjectClassification | null): string => [...new Set(value?.tags ?? [])].sort().join("\n");

function sameClassification(a: ProjectClassification | null, b: ProjectClassification | null): boolean {
  return (a?.purpose ?? null) === (b?.purpose ?? null) && (a?.environment ?? null) === (b?.environment ?? null) &&
    tagSet(a) === tagSet(b);
}

export function organizationPatch(
  project: { groupName: string | null; classification?: ProjectClassification | null },
  group: string, draft: ClassificationDraft,
): { groupName?: string | null; classification?: ProjectClassification | null } {
  const groupName = group.trim() || null;
  const classification = classificationValue(draft);
  const patch: { groupName?: string | null; classification?: ProjectClassification | null } = {};
  if (group !== (project.groupName ?? "") && groupName !== project.groupName) patch.groupName = groupName;
  if (!sameClassification(classification, project.classification ?? null)) patch.classification = classification;
  return patch;
}
