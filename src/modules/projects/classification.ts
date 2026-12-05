import { z } from "zod";

const label = z.string().trim().min(1).max(64).refine((value) => !/[\u0000-\u001f\u007f]/.test(value));
const tag = label.refine((value) => !value.includes(","));
const schema = z.object({ purpose: label.nullable(), environment: label.nullable(), tags: z.array(tag).max(20) }).strict();

export type ProjectClassification = z.infer<typeof schema>;

export function encodeClassification(input: unknown): string | null {
  if (input == null) return null;
  const { purpose, environment, tags } = schema.parse(input);
  const distinctTags = [...new Map(tags.map((tag) => [tag.toLowerCase(), tag])).values()].sort();
  return purpose || environment || distinctTags.length ? JSON.stringify({ purpose, environment, tags: distinctTags }) : null;
}

export function decodeClassification(value: unknown): ProjectClassification | null {
  if (typeof value !== "string") return null;
  try { return schema.parse(JSON.parse(value)); }
  catch { return null; }
}
