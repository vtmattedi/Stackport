import { z } from "zod";

export const classificationLabel = z.string().trim().min(1).max(64).refine((value) => !/[\u0000-\u001f\u007f]/.test(value));
export const classificationTag = classificationLabel.refine((value) => !value.includes(","));
export const classificationSchema = z.object({ purpose: classificationLabel.nullable(), environment: classificationLabel.nullable(), tags: z.array(classificationTag).max(20) }).strict();

export type ProjectClassification = z.infer<typeof classificationSchema>;

export function encodeClassification(input: unknown): string | null {
  if (input == null) return null;
  const { purpose, environment, tags } = classificationSchema.parse(input);
  const distinctTags = [...new Map(tags.map((tag) => [tag.toLowerCase(), tag])).values()].sort();
  return purpose || environment || distinctTags.length ? JSON.stringify({ purpose, environment, tags: distinctTags }) : null;
}

export function decodeClassification(value: unknown): ProjectClassification | null {
  if (typeof value !== "string") return null;
  try { return classificationSchema.parse(JSON.parse(value)); }
  catch { return null; }
}
