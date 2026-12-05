import type { ProjectClassification } from "../api/types";

export type ClassificationDraft = { purpose: string; environment: string; tags: string };
export const emptyClassification: ClassificationDraft = { purpose: "", environment: "", tags: "" };

export function classificationDraft(value?: ProjectClassification | null): ClassificationDraft {
  return { purpose: value?.purpose ?? "", environment: value?.environment ?? "", tags: value?.tags.join(", ") ?? "" };
}

export function classificationValue(value: ClassificationDraft): ProjectClassification | null {
  const purpose = value.purpose.trim() || null;
  const environment = value.environment.trim() || null;
  const tags = value.tags.split(",").map((tag) => tag.trim()).filter(Boolean);
  return purpose || environment || tags.length ? { purpose, environment, tags } : null;
}

export function matchesClassification(value: ProjectClassification | null | undefined, filter: ClassificationDraft): boolean {
  return (!filter.purpose || value?.purpose?.toLowerCase() === filter.purpose) &&
    (!filter.environment || value?.environment?.toLowerCase() === filter.environment) &&
    (!filter.tags || value?.tags.some((tag) => tag.toLowerCase() === filter.tags) === true);
}
