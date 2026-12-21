import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { updateOrganizationBatch } from "../../modules/projects/organizationBatch";
import { classificationLabel, classificationTag, encodeClassification } from "../../modules/projects/classification";
import { parseProjectGroupName, ProjectAdminError, updateProject } from "../../modules/projects/operations";
import { getProjectById } from "../../modules/deployments/operations";
import { emitProjectDataUpdate, emitProjectInventoryChanged } from "../../application/realtime";
import { publishProjectOrganization } from "../../application/projectOrganizationUpdates";
import type { ApiToken } from "../../modules/identity/apiTokens";
import { auditLog } from "../../shared/logger";
import { confirmationOwner, confirmations, type ConfirmationStore } from "./writeTools";

/**
 * How projects are grouped: the access group, purpose, environment and tags the dashboard shows. The change is
 * two steps like every write tool, because the group scopes tokens and OAuth grants. A token limited to a project group
 * cannot change a group at all: moving a project in or out of its group would widen or drop what the token can reach.
 */

const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;

export interface OrganizationChange {
  group?: string | null;
  purpose?: string | null;
  environment?: string | null;
  addTags?: string[];
  removeTags?: string[];
}

interface Current { group: string | null; purpose: string | null; environment: string | null; tags: string[]; inheritsFrom: number | null; name: string }

export interface OrganizationDeps {
  current(projectId: number): Current | null;
  /** Applies the change. Throws ProjectAdminError with a reason the caller can show. */
  apply(projectId: number, change: OrganizationChange): { fields: string[]; groupChanged: boolean };
  /** Renames the project. Throws ProjectAdminError with a reason the caller can show. */
  rename(projectId: number, name: string): void;
}

export function defaultOrganizationDeps(): OrganizationDeps {
  const current = (projectId: number): Current | null => {
    const project = getProjectById(projectId);
    if (!project) return null;
    return {
      name: project.name, group: project.groupName, inheritsFrom: project.branchParentId ?? null,
      purpose: project.classification?.purpose ?? null, environment: project.classification?.environment ?? null, tags: project.classification?.tags ?? [],
    };
  };
  return {
    current,
    rename: (projectId, name) => {
      const { project } = updateProject(projectId, { name });
      emitProjectDataUpdate(project.id, project);
      emitProjectInventoryChanged();
    },
    apply: (projectId, change) => {
      const now = current(projectId);
      if (!now) throw new ProjectAdminError(404, "Project not found");
      const classification = now.purpose || now.environment || now.tags.length ? { purpose: now.purpose, environment: now.environment, tags: now.tags } : null;
      const { updated } = updateOrganizationBatch({
        targets: [{ id: projectId, expected: { groupName: now.group, classification: classification && JSON.parse(encodeClassification(classification) ?? "null") } }],
        changes: {
          ...(change.group !== undefined ? { groupName: change.group } : {}),
          ...(change.purpose !== undefined ? { purpose: change.purpose } : {}),
          ...(change.environment !== undefined ? { environment: change.environment } : {}),
          ...(change.addTags || change.removeTags ? { tags: { add: change.addTags, remove: change.removeTags } } : {}),
        },
      });
      const entry = updated[0];
      if (entry) publishProjectOrganization([projectId], new Set(entry.groupChanged ? [projectId] : []));
      return entry ?? { fields: [], groupChanged: false };
    },
  };
}

function text(message: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text: message }], ...(isError ? { isError: true } : {}) };
}

function data(payload: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], structuredContent: payload };
}

/** The values the project would have, from the current ones and the requested change (tags match case-insensitively). */
export function plannedOrganization(now: Current, change: OrganizationChange): Pick<Current, "group" | "purpose" | "environment" | "tags"> {
  const tags = new Map(now.tags.map((tag) => [tag.toLowerCase(), tag]));
  for (const tag of change.addTags ?? []) if (!tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
  for (const tag of change.removeTags ?? []) tags.delete(tag.toLowerCase());
  return {
    group: change.group === undefined ? now.group : change.group,
    purpose: change.purpose === undefined ? now.purpose : change.purpose,
    environment: change.environment === undefined ? now.environment : change.environment,
    tags: [...tags.values()].sort(),
  };
}

/** The name `updateProject` would store: trimmed and cut to 100 characters. */
export function cleanProjectName(value: string): string {
  return value.trim().slice(0, 100);
}

function registerRenameTool(server: McpServer, token: ApiToken, deps: OrganizationDeps, store: ConfirmationStore): void {
  const actor = `token:${token.name}#${token.id}`;
  const tool = "stackport_rename_project";
  server.registerTool(
    tool,
    {
      title: "Rename project (destructive)",
      description: "DESTRUCTIVE: changes a project's name. Its deploy folder and Docker Compose project name are derived from the name, so the folder no longer matches until an administrator renames it under Settings > Maintenance > Deploy folders; running containers are not touched. Two steps: the first call returns what would change and a confirmationId; call again with the same arguments and that id to apply it.",
      inputSchema: {
        projectId: z.number().int().positive(),
        name: z.string().min(1).max(100).describe("The new name, up to 100 characters."),
        confirmationId: z.string().uuid().optional(),
      },
      annotations: DESTRUCTIVE,
    },
    async (input: { projectId: number; name: string; confirmationId?: string }) => {
      const { projectId, confirmationId } = input;
      const refuse = (reason: string, message: string): CallToolResult => {
        auditLog(actor, "mcp.write", tool, "fail", { tokenId: token.id, projectId, reason });
        return text(message, true);
      };
      const now = deps.current(projectId);
      if (!now) return refuse("not-found", `No project with id ${projectId}.`);
      if (token.projectGroup !== null && now.group !== token.projectGroup) {
        return refuse("outside-group", `This token may only act on projects in the group "${token.projectGroup}". Project ${projectId} is not in it.`);
      }
      const name = cleanProjectName(input.name);
      if (name === "") return refuse("invalid", "The name cannot be empty.");
      if (name === now.name) return data({ done: true, projectId, unchanged: true, name });
      const params = { name };
      if (!confirmationId) {
        const { id, expiresAt } = store.issue(confirmationOwner(token), "rename", projectId, params);
        auditLog(actor, "mcp.write.preview", tool, "ok", { tokenId: token.id, projectId });
        return data({
          requiresConfirmation: true,
          summary: `Rename "${now.name}" to "${name}". Its deploy folder is named after the project, so it no longer matches until an administrator renames it under Settings > Maintenance > Deploy folders. Running containers are not touched.`,
          confirmationId: id,
          expiresAt: new Date(expiresAt).toISOString(),
          next: `Nothing has changed. To proceed, call ${tool} again with the same arguments and this confirmationId.`,
        });
      }
      if (!store.consume(confirmationId, confirmationOwner(token), "rename", projectId, params)) {
        return refuse("bad-confirmation", "That confirmationId is unknown, expired, already used, or was issued for different arguments. Call the tool without it to get a new one.");
      }
      try {
        deps.rename(projectId, name);
        auditLog(actor, "mcp.write", tool, "ok", { tokenId: token.id, projectId, from: now.name, to: name });
        return data({ done: true, projectId, name, previousName: now.name });
      } catch (err) {
        if (err instanceof ProjectAdminError) return refuse("rejected", err.message);
        throw err;
      }
    },
  );
}

export function registerOrganizationTools(server: McpServer, token: ApiToken, deps: OrganizationDeps = defaultOrganizationDeps(), store: ConfirmationStore = confirmations): void {
  registerRenameTool(server, token, deps, store);
  const actor = `token:${token.name}#${token.id}`;
  const tool = "stackport_set_project_organization";
  server.registerTool(
    tool,
    {
      title: "Set project group, purpose, environment and tags (destructive)",
      description: "DESTRUCTIVE (security-sensitive): changes how a project is grouped. The group scopes API tokens and OAuth grants, so moving a project changes who can act on it; purpose, environment and tags are labels for finding it. Set group, purpose or environment (empty string clears it), and add or remove tags (at most 20 per project, 64 characters each, no commas). Leave a field out to keep it. A branch deployment inherits from its primary project: change that one. A token limited to a project group cannot change groups. Two steps: the first call returns what would change and a confirmationId; call again with the same arguments and that id to apply it.",
      inputSchema: {
        projectId: z.number().int().positive(),
        group: z.string().max(100).optional().describe("The project group. Empty to leave its group."),
        purpose: z.string().max(64).optional().describe("What the project is for, such as \"api\". Empty to clear."),
        environment: z.string().max(64).optional().describe("Such as \"production\" or \"staging\". Empty to clear."),
        addTags: z.array(z.string().min(1).max(64)).max(20).optional(),
        removeTags: z.array(z.string().min(1).max(64)).max(20).optional(),
        confirmationId: z.string().uuid().optional(),
      },
      annotations: DESTRUCTIVE,
    },
    async (input: { projectId: number; group?: string; purpose?: string; environment?: string; addTags?: string[]; removeTags?: string[]; confirmationId?: string }) => {
      const { projectId, confirmationId } = input;
      const refuse = (reason: string, message: string): CallToolResult => {
        auditLog(actor, "mcp.write", tool, "fail", { tokenId: token.id, projectId, reason });
        return text(message, true);
      };
      const now = deps.current(projectId);
      if (!now) return refuse("not-found", `No project with id ${projectId}.`);
      if (token.projectGroup !== null && now.group !== token.projectGroup) {
        return refuse("outside-group", `This token may only act on projects in the group "${token.projectGroup}". Project ${projectId} is not in it.`);
      }
      if (now.inheritsFrom !== null) return refuse("branch", `Project ${projectId} is a branch deployment and inherits its organization from project ${now.inheritsFrom}. Change that one.`);

      let change: OrganizationChange;
      try {
        change = {
          ...(input.group !== undefined ? { group: parseProjectGroupName(input.group) } : {}),
          ...(input.purpose !== undefined ? { purpose: input.purpose.trim() === "" ? null : classificationLabel.parse(input.purpose) } : {}),
          ...(input.environment !== undefined ? { environment: input.environment.trim() === "" ? null : classificationLabel.parse(input.environment) } : {}),
          ...(input.addTags ? { addTags: input.addTags.map((tag) => classificationTag.parse(tag)) } : {}),
          ...(input.removeTags ? { removeTags: input.removeTags.map((tag) => classificationTag.parse(tag)) } : {}),
        };
      } catch (err) {
        return refuse("invalid", err instanceof ProjectAdminError ? err.message : "Names must be 1-64 characters without control characters, and tags cannot contain commas.");
      }
      if (token.projectGroup !== null && change.group !== undefined && change.group !== now.group) {
        return refuse("group-change", `This token is limited to the project group "${token.projectGroup}" and cannot move projects between groups.`);
      }
      const next = plannedOrganization(now, change);
      if (next.tags.length > 20) return refuse("too-many-tags", "That would leave the project with more than 20 tags.");
      const changed = [
        ...(next.group !== now.group ? ["group"] : []),
        ...(next.purpose !== now.purpose ? ["purpose"] : []),
        ...(next.environment !== now.environment ? ["environment"] : []),
        ...(next.tags.join("\n") !== [...now.tags].sort().join("\n") ? ["tags"] : []),
      ];
      if (changed.length === 0) return data({ done: true, projectId, unchanged: true, organization: next });

      // Binds the result the preview showed, so what runs is what was shown even if the project changed in between.
      const params = { organization: JSON.stringify(next) };
      if (!confirmationId) {
        const { id, expiresAt } = store.issue(confirmationOwner(token), "organization", projectId, params);
        auditLog(actor, "mcp.write.preview", tool, "ok", { tokenId: token.id, projectId, fields: changed });
        return data({
          requiresConfirmation: true,
          summary: `Change ${changed.join(", ")} of "${now.name}". Now: ${JSON.stringify({ group: now.group, purpose: now.purpose, environment: now.environment, tags: now.tags })}. After: ${JSON.stringify(next)}.${changed.includes("group") ? " The group scopes API tokens and OAuth grants limited to a group, so who can act on this project changes." : ""}`,
          confirmationId: id,
          expiresAt: new Date(expiresAt).toISOString(),
          next: `Nothing has changed. To proceed, call ${tool} again with the same arguments and this confirmationId.`,
        });
      }
      if (!store.consume(confirmationId, confirmationOwner(token), "organization", projectId, params)) {
        return refuse("bad-confirmation", "That confirmationId is unknown, expired, already used, or was issued for different arguments. Call the tool without it to get a new one.");
      }
      try {
        const applied = deps.apply(projectId, change);
        auditLog(actor, "mcp.write", tool, "ok", { tokenId: token.id, projectId, fields: applied.fields });
        return data({ done: true, projectId, fields: applied.fields, organization: next });
      } catch (err) {
        if (err instanceof ProjectAdminError) return refuse("rejected", err.message);
        throw err;
      }
    },
  );
}
