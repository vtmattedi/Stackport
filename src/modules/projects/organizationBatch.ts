import { z } from "zod";
import { getDatabase } from "../../config/database";
import { classificationLabel, classificationSchema, classificationTag, decodeClassification, encodeClassification, type ProjectClassification } from "./classification";
import { parseProjectGroupName, ProjectAdminError, updateProject } from "./operations";

const expectedOrganization = z.object({
  groupName: z.string().nullable(),
  classification: classificationSchema.nullable(),
}).strict();

const inputSchema = z.object({
  targets: z.array(z.object({
    id: z.number().int().positive(),
    expected: expectedOrganization,
  }).strict()).min(1),
  changes: z.object({
    groupName: z.string().nullable().optional(),
    purpose: classificationLabel.nullable().optional(),
    environment: classificationLabel.nullable().optional(),
    tags: z.object({ add: z.array(classificationTag).optional(), remove: z.array(classificationTag).optional() }).strict().optional(),
  }).strict(),
}).strict();

type Changes = z.infer<typeof inputSchema>["changes"];
type OrganizationRow = { id: number; group_name: string | null; classification_json: string | null; branch_parent_id: number | null };
type OrganizationUpdate = { groupName?: string | null; classification?: ProjectClassification | null };
interface OrganizationBatchResult {
  updated: { id: number; fields: string[]; groupChanged: boolean }[];
  unchanged: number[];
}

function nextClassification(current: ProjectClassification | null, changes: Changes): ProjectClassification {
  const tags = new Map((current?.tags ?? []).map((tag) => [tag.toLowerCase(), tag]));
  for (const tag of changes.tags?.add ?? []) {
    const key = tag.toLowerCase();
    if (!tags.has(key)) tags.set(key, tag);
  }
  // Removal wins when a tag is both added and removed.
  for (const tag of changes.tags?.remove ?? []) tags.delete(tag.toLowerCase());
  return {
    purpose: changes.purpose === undefined ? current?.purpose ?? null : changes.purpose,
    environment: changes.environment === undefined ? current?.environment ?? null : changes.environment,
    tags: [...tags.values()],
  };
}

/** Called by the administrator dashboard. The write path remains the single-project operation, including branch inheritance. */
export function updateOrganizationBatch(input: unknown): OrganizationBatchResult {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new ProjectAdminError(400, "Enter valid organization changes and include the current values for each selected project.");
  const { targets, changes } = parsed.data;
  if (new Set(targets.map(({ id }) => id)).size !== targets.length) throw new ProjectAdminError(400, "Select each project once.");
  const requestedGroup = changes.groupName === undefined ? undefined : parseProjectGroupName(changes.groupName);
  const db = getDatabase();
  return db.transaction(() => {
    const find = db.prepare("SELECT id, group_name, classification_json, branch_parent_id FROM projects WHERE id = ?");
    const planned: Array<{ id: number; patch: OrganizationUpdate; fields: string[] }> = [];
    const unchanged: number[] = [];
    for (const { id, expected } of targets) {
      const row = find.get(id) as OrganizationRow | undefined;
      if (!row) throw new ProjectAdminError(409, "A selected project is unavailable. Refresh the selection and try again.");
      if (row.branch_parent_id !== null) throw new ProjectAdminError(409, "A selected branch inherits organization. Edit its primary project.");
      const existing = decodeClassification(row.classification_json);
      const current = encodeClassification(existing);
      const next = nextClassification(existing, changes);
      if (next.tags.length > 20) throw new ProjectAdminError(400, "The changes would leave a selected project with more than 20 tags.");
      const encoded = encodeClassification(next);
      const patch: OrganizationUpdate = {};
      const fields: string[] = [];
      if (requestedGroup !== undefined && requestedGroup !== row.group_name) {
        patch.groupName = requestedGroup;
        fields.push("group");
      }
      if (encoded !== current) {
        patch.classification = encoded === null ? null : next;
        if (next.purpose !== (existing?.purpose ?? null)) fields.push("purpose");
        if (next.environment !== (existing?.environment ?? null)) fields.push("environment");
        if (JSON.stringify(next.tags) !== JSON.stringify(existing?.tags ?? [])) fields.push("tags");
      }
      if (fields.length === 0) {
        unchanged.push(id);
        continue;
      }
      if (row.group_name !== expected.groupName || current !== encodeClassification(expected.classification)) {
        throw new ProjectAdminError(409, "Organization changed after selection. Refresh the projects and review the batch again.");
      }
      planned.push({ id, patch, fields });
    }

    const updated = planned.map(({ id, patch, fields }) => {
      const result = updateProject(id, patch);
      return { id, fields, groupChanged: result.groupChanged };
    });
    return { updated, unchanged };
  }).immediate();
}
