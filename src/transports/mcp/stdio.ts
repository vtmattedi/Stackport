import { startProjectDomainTls } from "../../modules/ingress/hostnameOps";
import { createProjectEnvFile, deleteProjectEnvFile, listProjectEnvFiles, normalizeEnvRelativePath, parseEnvVariables, updateProjectEnvFile } from "../../modules/projects/envFiles";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult, ListResourcesResult } from "@modelcontextprotocol/sdk/types.js";
import * as fs from "fs/promises";
import * as path from "path";
import { z } from "zod";
import { config } from "../../config/env";
import { closeDatabase, initializeDatabase } from "../../config/database";
import type { ProjectEnvFile } from "../../modules/projects/envFiles";
import {
  getProjectIngressTargets,
  ensureProjectProxyNetwork,
  buildProject,
  composeProject,
  deployProject,
  pullProject,
  scanProjectRepoFolders,
  stopProject,
} from "../../modules/deployments/operations";
import {
  createProject,
  listCredentials,
  listProjects,
  requireInstance,
  requireProject,
  setInstancePaused,
  updateInstance,
  updateProject,
} from "../../modules/projects/operations";
import {
  addProjectDomain,
  listProjectDomains,
  removeProjectDomain,
  setProjectDomainSsl,
} from "../../modules/ingress/domains";
import { writeNginxConfig } from "../../modules/ingress/nginx/configWriter";
import { packageVersion } from "../../modules/maintenance/version";
import { assignNetworkGroup } from "../../modules/deployments/networkGroupAssignment";
import { getInstanceNetworkView, listNetworkGroupsView } from "./readModel";
import { createInstance, listInstanceViews } from "../../modules/projects/instanceLifecycle";
import { destroyInstance, destroyProject } from "../../modules/projects/destroy";
import { queueInstanceFirstDeploy } from "../../modules/deployments/firstDeploy";

const idSchema = z.coerce.number().int().positive();
const projectIdSchema = idSchema;
const credentialTypeSchema = z.enum(["github", "webhook", "api_key"]).optional();
const nullableStringSchema = z.union([z.string(), z.null()]);
const optionalNullableStringSchema = nullableStringSchema.optional();
const envVariableSchema = z.object({
  key: z.string().min(1),
  value: z.string(),
});

function toolResult(data: Record<string, unknown>, text?: string): CallToolResult {
  return {
    content: [{ type: "text", text: text ?? JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

function redactEnvFile(envFile: ProjectEnvFile): Record<string, unknown> {
  return {
    ...envFile,
    variables: envFile.variables.map((variable) => ({
      key: variable.key,
      value: "[redacted]",
    })),
  };
}

async function readSkillsMarkdown(): Promise<string> {
  const skillsPath = path.resolve(process.cwd(), ".agents/skills/stackport/SKILL.md");
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  return fs.readFile(skillsPath, "utf8");
}

async function applyNginx(apply: boolean): Promise<unknown | null> {
  if (!apply) return null;
  return writeNginxConfig();
}

async function runProjectAction(instanceId: number, action: "pull" | "build" | "deploy" | "compose" | "stop"): Promise<unknown> {
  switch (action) {
    case "pull":
      return pullProject(instanceId);
    case "build":
      return buildProject(instanceId);
    case "deploy":
      return deployProject(instanceId);
    case "compose":
      return composeProject(instanceId);
    case "stop":
      return stopProject(instanceId);
  }
}

function registerResources(server: McpServer): void {
  server.registerResource(
    "stackport-project-prep-skill",
    "stackport://skills/project-prep",
    {
      title: "Stackport Project Preparation Skill",
      description: "Agent-facing instructions for preparing a repository to deploy on Stackport.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [{
        uri: uri.href,
        mimeType: "text/markdown",
        text: await readSkillsMarkdown(),
      }],
    })
  );

  server.registerResource(
    "stackport-projects",
    "stackport://projects",
    {
      title: "Stackport Projects",
      description: "Current Stackport project records as JSON.",
      mimeType: "application/json",
    },
    (uri) => ({
      contents: [{
        uri: uri.href,
        mimeType: "application/json",
        text: JSON.stringify({ projects: listProjects() }, null, 2),
      }],
    })
  );

  server.registerResource(
    "stackport-project",
    new ResourceTemplate("stackport://projects/{projectId}", {
      list: (): ListResourcesResult => ({
        resources: listProjects().map((project) => ({
          uri: `stackport://projects/${project.id}`,
          name: `Project ${project.id}: ${project.name}`,
          title: project.name,
          description: project.githubRepo ?? "Stackport project",
          mimeType: "application/json",
        })),
      }),
      complete: {
        projectId: (): string[] => listProjects().map((project) => String(project.id)),
      },
    }),
    {
      title: "Stackport Project",
      description: "A single Stackport project record with its instances.",
      mimeType: "application/json",
    },
    (uri, variables) => {
      const rawProjectId = Array.isArray(variables["projectId"]) ? variables["projectId"][0] : variables["projectId"];
      const project = requireProject(Number(rawProjectId));
      return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify({ project, instances: listInstanceViews(project.id) }, null, 2) }] };
    }
  );

  server.registerResource(
    "stackport-instance",
    new ResourceTemplate("stackport://instances/{instanceId}", { list: undefined }),
    {
      title: "Stackport Instance",
      description: "A single instance with redacted env-file metadata.",
      mimeType: "application/json",
    },
    (uri, variables) => {
      const rawId = Array.isArray(variables["instanceId"]) ? variables["instanceId"][0] : variables["instanceId"];
      const instanceId = Number(rawId);
      const instance = requireInstance(instanceId);
      const envFiles = listProjectEnvFiles(instanceId).map(redactEnvFile);
      return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify({ instance, envFiles }, null, 2) }] };
    }
  );
}

function registerTools(server: McpServer): void {
  server.registerTool(
    "stackport_status",
    {
      title: "Stackport Status",
      description: "Show Stackport MCP runtime paths and summary counts.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    () => toolResult({
      deployRoot: config.deployRoot,
      nginxPath: config.nginxPath,
      sqlitePath: config.sqlitePath,
      projectCount: listProjects().length,
      credentialCount: listCredentials().length,
      projectPrepResource: "stackport://skills/project-prep",
    })
  );

  server.registerTool(
    "stackport_list_projects",
    {
      title: "List Projects",
      description: "List Stackport projects, each with its instances (every instance has its own instanceId for runtime tools).",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    () => toolResult({ projects: listProjects().map((project) => ({ ...project, instances: listInstanceViews(project.id) })) })
  );

  server.registerTool(
    "stackport_get_project",
    {
      title: "Get Project",
      description: "Get one Stackport project with its instances.",
      inputSchema: { projectId: projectIdSchema },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (input) => {
      const project = requireProject(input.projectId);
      return toolResult({ project, instances: listInstanceViews(project.id) });
    }
  );

  server.registerTool(
    "stackport_get_instance",
    {
      title: "Get Instance",
      description: "Get one instance (its runtime settings and project) plus redacted env-file metadata.",
      inputSchema: { instanceId: idSchema },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (input) => {
      const instance = requireInstance(input.instanceId);
      return toolResult({ instance, envFiles: listProjectEnvFiles(input.instanceId).map(redactEnvFile) });
    }
  );

  server.registerTool(
    "stackport_list_credentials",
    {
      title: "List Credentials",
      description: "List credential IDs and aliases without secret values. Filter by type when needed.",
      inputSchema: { type: credentialTypeSchema },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (input) => toolResult({ credentials: listCredentials(input.type) })
  );

  server.registerTool(
    "stackport_create_project",
    {
      title: "Create Project",
      description: "Create a Stackport project and its primary instance for a GitHub repository. Set groupName to organize navigation. Pull/configure the repository, discover ingress targets, then add domains with service and container port.",
      inputSchema: {
        name: z.string().min(1),
        groupName: optionalNullableStringSchema,
        githubRepo: z.string().min(1),
        healthCheckEndpoint: z.string().optional(),
        healthCheckIntervalS: z.coerce.number().int().min(0).optional(),
        credentialId: z.coerce.number().int().positive().optional(),
        githubCredentialId: z.coerce.number().int().positive().optional(),
        desiredBranch: z.string().optional(),
        applyNginx: z.boolean().optional().default(true),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (input) => {
      const { project, instance } = createProject(input);
      const nginx = await applyNginx(input.applyNginx);
      return toolResult({ project, instance, nginx });
    }
  );

  server.registerTool(
    "stackport_update_project",
    {
      title: "Update Project",
      description: "DESTRUCTIVE: overwrites the project's stored settings with the values given (a field set to null is cleared). Project-level only: name, group, repository, credentials, Compose policy and hardened defaults. Runtime settings belong to an instance: use stackport_update_instance.",
      inputSchema: {
        projectId: projectIdSchema,
        name: z.string().min(1).optional(),
        groupName: optionalNullableStringSchema,
        githubRepo: optionalNullableStringSchema,
        credentialId: z.union([z.coerce.number().int().positive(), z.null()]).optional(),
        githubCredentialId: z.union([z.coerce.number().int().positive(), z.null()]).optional(),
        composePolicyEnforced: z.boolean().optional(),
        hardenedDefaults: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    (input) => {
      const { projectId, ...patch } = input;
      const { project } = updateProject(projectId, patch);
      return toolResult({ project });
    }
  );

  server.registerTool(
    "stackport_delete_project",
    {
      title: "Delete Project",
      description: "DESTRUCTIVE and permanent: removes the project and every instance it has, with all containers, volumes, checkouts, domains and history.",
      inputSchema: { projectId: projectIdSchema },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async (input) => {
      const result = await destroyProject(input.projectId);
      if (!result.ok) throw new Error(result.error);
      return toolResult({ deleted: true, projectId: input.projectId });
    }
  );

  server.registerTool(
    "stackport_create_instance",
    {
      title: "Create Instance",
      description: "Add a secondary instance to a GitHub project and queue its first deploy. name defaults to the branch; envMode is independent (default) or shared_primary (reads the primary's env files live).",
      inputSchema: {
        projectId: projectIdSchema,
        branch: z.string().min(1),
        name: z.string().min(1).optional(),
        environment: z.string().optional(),
        envMode: z.enum(["independent", "shared_primary"]).optional(),
        deployTrigger: z.enum(["poller", "webhook", "manual"]).optional(),
        generateHostname: z.boolean().optional(),
        commentOnPullRequest: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    (input) => {
      const { projectId, ...rest } = input;
      const instance = createInstance(projectId, rest);
      const action = queueInstanceFirstDeploy(instance.id, "mcp");
      return toolResult({ instance, firstDeployActionId: action?.id ?? null });
    }
  );

  server.registerTool(
    "stackport_update_instance",
    {
      title: "Update Instance",
      description: "DESTRUCTIVE: overwrites an instance's runtime settings with the values given (a field set to null is cleared) and can change how it is routed: name, environment, branch, health check and nginx extras. Project-wide settings use stackport_update_project.",
      inputSchema: {
        instanceId: idSchema,
        name: z.string().min(1).optional(),
        environment: optionalNullableStringSchema,
        desiredBranch: optionalNullableStringSchema,
        healthCheckEndpoint: optionalNullableStringSchema,
        healthCheckDomainId: z.union([z.coerce.number().int().positive(), z.null()]).optional(),
        healthCheckIntervalS: z.coerce.number().int().min(0).optional(),
        nginxExtraConfig: optionalNullableStringSchema,
        nginxExtraBlocks: optionalNullableStringSchema,
        applyNginx: z.boolean().optional().default(true),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async (input) => {
      const { instanceId, applyNginx: apply, ...patch } = input;
      const { instance, nginxFieldsChanged } = updateInstance(instanceId, patch);
      const nginx = nginxFieldsChanged ? await applyNginx(apply) : null;
      return toolResult({ instance, nginx, nginxFieldsChanged });
    }
  );

  server.registerTool(
    "stackport_delete_instance",
    {
      title: "Delete Instance",
      description: "DESTRUCTIVE and permanent: removes a secondary instance with its containers, volumes, checkout, domains and history. The primary instance is deleted only with its project.",
      inputSchema: { instanceId: idSchema },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async (input) => {
      const result = await destroyInstance(input.instanceId);
      if (!result.ok) throw new Error(result.error);
      return toolResult({ deleted: true, instanceId: input.instanceId });
    }
  );

  server.registerTool(
    "stackport_set_instance_paused",
    {
      title: "Set Instance Paused",
      description: "DESTRUCTIVE: pausing removes the instance's domains from nginx, so they stop being served. Paused instances are excluded from generated nginx routes.",
      inputSchema: {
        instanceId: idSchema,
        paused: z.boolean(),
        applyNginx: z.boolean().optional().default(true),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (input) => {
      const instance = setInstancePaused(input.instanceId, input.paused);
      const nginx = await applyNginx(input.applyNginx);
      return toolResult({ instance, nginx });
    }
  );

  server.registerTool(
    "stackport_list_instance_domains",
    {
      title: "List Project Domains",
      description: "List every domain routed to a project. Each domain routes to its own Compose service and container port.",
      inputSchema: { instanceId: idSchema },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (input) => {
      requireInstance(input.instanceId);
      return toolResult({ domains: listProjectDomains(input.instanceId) });
    }
  );

  server.registerTool("stackport_get_instance_ingress_targets", {
    title: "Get Project Ingress Targets",
    description: "Discover Compose services and container ports after pulling the repository and configuring env files.",
    inputSchema: {instanceId: idSchema, composeFile: z.string().optional()},
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  }, async (input) => toolResult({targets: await getProjectIngressTargets(input.instanceId, input.composeFile)}));

  server.registerTool(
    "stackport_list_network_groups",
    {
      title: "List Network Groups",
      description: "List network groups: projects that reach each other's shared services without a public domain, with the hostname (<service>.p<instanceId>) each shared service answers to.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    () => toolResult({ ...listNetworkGroupsView() })
  );

  server.registerTool(
    "stackport_get_instance_network_group",
    {
      title: "Get Project Network Group",
      description: "Show a project's network group, the services it shares, the services its Compose file has, and the other projects in the group.",
      inputSchema: { instanceId: idSchema },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      const view = await getInstanceNetworkView(input.instanceId);
      if (!view) throw new Error(`No project with id ${input.instanceId}.`);
      return toolResult({ ...view });
    }
  );

  server.registerTool(
    "stackport_set_instance_network_group",
    {
      title: "Set Project Network Group",
      description: "DESTRUCTIVE (security-sensitive): changes which projects can reach this project's services, and what it can reach, on any port; applied to running containers immediately, and taking a service out cuts live connections. Put a project in a network group (empty group to leave) and choose which of its services the other projects in the group can reach, as <service>.p<instanceId>. Nothing is shared unless listed. The shared services can also reach what the others share, on any port. Applied to running containers now and after each deploy.",
      inputSchema: {
        instanceId: idSchema,
        group: z.string().max(40).describe("Lower-case letters, digits, - and _. Empty to leave the group."),
        services: z.array(z.string().min(1).max(63)).max(50).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      const result = await assignNetworkGroup(input.instanceId, input.group, input.services ?? []);
      return toolResult({ ...(await getInstanceNetworkView(input.instanceId)), applied: result.applied, ...(result.warning ? { warning: result.warning } : {}) });
    }
  );

  server.registerTool(
    "stackport_add_instance_domain",
    {
      title: "Add Project Domain",
      description: "Route a domain to a detected Compose service/container port. HTTPS is requested by default when applying nginx. Pull the repository first and use the ingress-targets tool to discover valid targets.",
      inputSchema: {
        instanceId: idSchema,
        domain: z.string().min(1),
        service: z.string().min(1),
        containerPort: z.coerce.number().int().min(1).max(65535),
        allowHttp: z.boolean().optional(),
        applyNginx: z.boolean().optional().default(true),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (input) => {
      const targets = await getProjectIngressTargets(input.instanceId);
      if (!targets.some(target => target.service === input.service && target.containerPort === input.containerPort)) throw new Error("Choose a detected ingress target from the project Compose config.");
      const domain = addProjectDomain(input.instanceId, input.domain, input.allowHttp !== true, input.service, input.containerPort);
      if (input.applyNginx && domain.useSsl) {
        const action = startProjectDomainTls(domain, "mcp");
        return toolResult({ domain, sslActionId: action?.id });
      }
      await ensureProjectProxyNetwork(input.instanceId);
      const nginx = await applyNginx(input.applyNginx);
      return toolResult({ domain, nginx });
    }
  );

  server.registerTool(
    "stackport_delete_instance_domain",
    {
      title: "Delete Project Domain",
      description: "DESTRUCTIVE: removes the route, and the domain stops being served. Stop routing a domain to a project. Does not touch any issued certificate files on disk. Optionally apply nginx after removing.",
      inputSchema: {
        instanceId: idSchema,
        domainId: z.coerce.number().int().positive(),
        applyNginx: z.boolean().optional().default(true),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async (input) => {
      const deleted = removeProjectDomain(input.instanceId, input.domainId);
      const nginx = deleted ? await applyNginx(input.applyNginx) : null;
      return toolResult({ deleted, nginx });
    }
  );

  server.registerTool(
    "stackport_set_instance_domain_ssl",
    {
      title: "Set Project Domain SSL",
      description: "DESTRUCTIVE: changes how a live domain is served; turning HTTPS on without a certificate breaks it. Toggle whether a project's domain is served over HTTPS. Does not issue a certificate — the domain must already have one (see certbot tools) for this to actually take effect. Optionally apply nginx after toggling.",
      inputSchema: {
        instanceId: idSchema,
        domainId: z.coerce.number().int().positive(),
        useSsl: z.boolean(),
        applyNginx: z.boolean().optional().default(true),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (input) => {
      const domain = setProjectDomainSsl(input.instanceId, input.domainId, input.useSsl);
      if (input.applyNginx && domain?.useSsl && domain.service && domain.containerPort) {
        const action = startProjectDomainTls(domain, "mcp");
        return toolResult({ domain, sslActionId: action?.id });
      }
      const nginx = domain ? await applyNginx(input.applyNginx) : null;
      return toolResult({ domain, nginx });
    }
  );

  server.registerTool(
    "stackport_list_instance_env_files",
    {
      title: "List Project Env Files",
      description: "List Stackport-managed project env files with values redacted.",
      inputSchema: { instanceId: idSchema },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (input) => {
      requireInstance(input.instanceId);
      return toolResult({ envFiles: listProjectEnvFiles(input.instanceId).map(redactEnvFile) });
    }
  );

  server.registerTool(
    "stackport_set_instance_env_file",
    {
      title: "Set Project Env File",
      description: "DESTRUCTIVE: replaces the env file's contents (existing values are overwritten); it applies on the next deploy. Create or replace one Stackport-managed .env file. Values are accepted but redacted from the response.",
      inputSchema: {
        instanceId: idSchema,
        relativePath: z.string().min(1),
        variables: z.array(envVariableSchema),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (input) => {
      requireInstance(input.instanceId);
      const relativePath = normalizeEnvRelativePath(input.relativePath);
      const variables = parseEnvVariables(input.variables);
      if (!relativePath || !variables) {
        throw new Error("Env file needs a safe .env relative path and unique KEY=value pairs");
      }

      const existing = listProjectEnvFiles(input.instanceId).find((envFile) => envFile.relativePath === relativePath);
      const envFile = existing
        ? updateProjectEnvFile(existing.id, input.instanceId, relativePath, variables)
        : createProjectEnvFile(input.instanceId, relativePath, variables);
      if (!envFile) throw new Error("Env file could not be saved");
      return toolResult({ envFile: redactEnvFile(envFile) });
    }
  );

  server.registerTool(
    "stackport_delete_instance_env_file",
    {
      title: "Delete Project Env File",
      description: "DESTRUCTIVE: deletes the env file and its values. Delete a Stackport-managed env file by id or relative path.",
      inputSchema: {
        instanceId: idSchema,
        envFileId: z.coerce.number().int().positive().optional(),
        relativePath: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (input) => {
      requireInstance(input.instanceId);
      const envFileId = input.envFileId ?? listProjectEnvFiles(input.instanceId)
        .find((envFile) => envFile.relativePath === normalizeEnvRelativePath(input.relativePath ?? ""))?.id;
      if (!envFileId) throw new Error("envFileId or a matching relativePath is required");
      const deleted = deleteProjectEnvFile(envFileId, input.instanceId);
      return toolResult({ deleted, envFileId });
    }
  );

  server.registerTool(
    "stackport_run_instance_action",
    {
      title: "Run Project Action",
      description: "DESTRUCTIVE for deploy, compose and stop: they replace or stop the running containers (a short outage; a stopped project stays down). pull and build do not touch what is running. Run a project action: pull, build, deploy, compose, or stop.",
      inputSchema: {
        instanceId: idSchema,
        action: z.enum(["pull", "build", "deploy", "compose", "stop"]),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async (input) => toolResult({ result: await runProjectAction(input.instanceId, input.action) })
  );

  server.registerTool(
    "stackport_scan_repo_folders",
    {
      title: "Scan Repo Folders",
      description: "Scan DEPLOY_ROOT for matched, missing, mismatched, and orphaned project folders.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => toolResult({ scan: await scanProjectRepoFolders() })
  );

  server.registerTool(
    "stackport_apply_nginx_config",
    {
      title: "Apply Nginx Config",
      description: "DESTRUCTIVE: reloads nginx for every project, so a bad route can interrupt other domains (the config is validated first and rolled back on failure). Regenerate and reload Stackport nginx config from current project records.",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async () => toolResult({ nginx: await writeNginxConfig() })
  );
}

function createServer(): McpServer {
  const server = new McpServer(
    {
      name: "stackport",
      title: "Stackport",
      version: packageVersion(),
    },
    {
      instructions: [
        "Use this server to inspect and operate Stackport projects on the local Stackport host.",
        "Read stackport://skills/project-prep before preparing an application repository for Stackport deployment.",
        "Tools whose description starts with DESTRUCTIVE: change, interrupt or remove something that is running or overwrite stored data (they also carry destructiveHint). Do not call one unless the user has asked for that change.",
        "Env-file tool responses redact values; do not request stored secret values unless the user provides them in the current task.",
      ].join(" "),
    }
  );
  registerResources(server);
  registerTools(server);
  return server;
}

async function main(): Promise<void> {
  initializeDatabase();
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

process.on("SIGINT", () => {
  closeDatabase();
  process.exit(0);
});

process.on("SIGTERM", () => {
  closeDatabase();
  process.exit(0);
});

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`${message}\n`);
  closeDatabase();
  process.exit(1);
});
