import { json, Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { requireApiToken } from "../../modules/identity/middleware/apiToken";
import type { ApiToken } from "../../modules/identity/apiTokens";
import { auditLog } from "../../shared/logger";
import { getInstanceIngressHealthView, getInstanceNetworkView, getInstanceView, getProjectSummaryView, getStatusView, listDockerNetworksView, listGithubRepositoriesView, listManagedDomainsView, listNetworkGroupsView, listProjectOrganizationView, listProjectsView } from "./readModel";
import { registerActionLogTool, registerLogTools } from "./logTools";
import { mayActOn, registerWriteTools } from "./writeTools";
import { registerOrganizationTools } from "./organizationTools";
import { registerSetupReadTools, registerSetupWriteTools } from "./setupTools";
import { registerActionStatusTools } from "./actionTools";
import { registerDnsTools } from "./dnsTools";
import { packageVersion } from "../../modules/maintenance/version";

/**
 * The MCP endpoint at /mcp: Streamable HTTP, stateless (a fresh server per request),
 * JSON responses, API-token auth with the `read` scope. It runs inside the app, so it
 * reads the same state the UI does. A token that also has the `write` scope gets the
 * deploy, rollback, restart and stop tools (writeTools.ts); a read token never sees
 * them. The stdio server (server.ts) is separate and unchanged.
 */

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

function result(data: object): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data as Record<string, unknown>,
  };
}

function notFound(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

export function buildMcpServer(token: ApiToken): McpServer {
  const server = new McpServer({ name: "stackport", version: packageVersion() }, {
    instructions: "Tools whose description starts with DESTRUCTIVE: can change or interrupt running services or overwrite data. Only use them when the user asks for the change. For project changes, show the preview and use its confirmationId only after the user agrees. DNS requests are applied by a signed-in administrator under Settings → Domains.",
  });
  const actor = `token:${token.name}#${token.id}`;
  const audit = (tool: string, meta: Record<string, unknown> = {}): void =>
    auditLog(actor, "mcp.tool", tool, "ok", { tokenId: token.id, ...meta });

  server.registerTool(
    "stackport_status",
    {
      title: "Stackport status",
      description: "Stackport version and how many projects are up, down, unknown or paused.",
      annotations: READ_ONLY,
    },
    async () => {
      audit("stackport_status");
      return result(await getStatusView());
    }
  );

  server.registerTool(
    "stackport_list_projects",
    {
      title: "List projects",
      description: "Every project with its group, purpose, environment, tags, repository, branch, deploy trigger, health, last commit and domains. Give group, tag, environment or purpose to list only the matching projects (all that are given must match, ignoring case); a group of \"\" lists the projects with no group.",
      inputSchema: {
        group: z.string().max(100).optional(),
        tag: z.string().max(64).optional(),
        environment: z.string().max(64).optional(),
        purpose: z.string().max(64).optional(),
      },
      annotations: READ_ONLY,
    },
    (filter: { group?: string; tag?: string; environment?: string; purpose?: string }) => {
      audit("stackport_list_projects", { ...filter });
      return result({ projects: listProjectsView(filter) });
    }
  );

  server.registerTool(
    "stackport_list_project_groups",
    {
      title: "List project groups, environments, purposes and tags",
      description: "How projects are grouped: every project group with its projects (the group-less ones have a null name), and every environment, purpose and tag in use with how many projects have it. Use it to pick a value for stackport_list_projects filters or stackport_set_project_organization.",
      annotations: READ_ONLY,
    },
    () => {
      audit("stackport_list_project_groups");
      return result(listProjectOrganizationView());
    }
  );

  server.registerTool(
    "stackport_get_project",
    {
      title: "Get project",
      description: "One project: its name, group, purpose, tags, repository and every instance (each with its own instanceId, branch, environment, health, last commit and domains). Use an instanceId for anything that runs: deploys, logs, env files, domains.",
      inputSchema: { projectId: z.number().int().positive() },
      annotations: READ_ONLY,
    },
    ({ projectId }) => {
      audit("stackport_get_project", { projectId });
      const view = getProjectSummaryView(projectId);
      return view && mayActOn(token, { groupName: view.group }) ? result(view) : notFound(`No project with id ${projectId}.`);
    }
  );

  server.registerTool(
    "stackport_get_instance",
    {
      title: "Get instance",
      description: "One instance's details: the summary fields plus its Compose file, last 10 deployments, containers and the action running now, if any.",
      inputSchema: { instanceId: z.number().int().positive() },
      annotations: READ_ONLY,
    },
    async ({ instanceId }) => {
      audit("stackport_get_instance", { instanceId });
      const view = await getInstanceView(instanceId);
      return view ? result(view) : notFound(`No instance with id ${instanceId}.`);
    }
  );

  server.registerTool(
    "stackport_list_network_groups",
    {
      title: "List network groups",
      description: "Every network group (projects that can reach each other's shared services without a public domain), with its projects and the hostname each shared service answers to, such as db.p7.",
      annotations: READ_ONLY,
    },
    () => {
      audit("stackport_list_network_groups");
      return result(listNetworkGroupsView());
    }
  );

  server.registerTool(
    "stackport_get_instance_network_group",
    {
      title: "Get instance network group",
      description: "One instance's network group: the group it is in, which of its services it shares, which services its Compose file has, and the other instances in the group.",
      inputSchema: { instanceId: z.number().int().positive() },
      annotations: READ_ONLY,
    },
    async ({ instanceId }) => {
      audit("stackport_get_instance_network_group", { instanceId });
      const view = await getInstanceNetworkView(instanceId);
      return view ? result(view) : notFound(`No instance with id ${instanceId}.`);
    }
  );

  server.registerTool(
    "stackport_list_github_repositories",
    {
      title: "List GitHub repositories",
      description: "The repositories the GitHub App can use (from the accounts connected in Settings > GitHub), with their account, visibility and default branch, and the project each one already deploys as, if any. Use it to choose a repository for stackport_create_project_from_repository.",
      annotations: READ_ONLY,
    },
    () => {
      audit("stackport_list_github_repositories");
      return result(listGithubRepositoriesView());
    }
  );

  server.registerTool(
    "stackport_list_docker_networks",
    {
      title: "List Docker networks",
      description: "Every Docker network on the host with who owns it (a project, a network group, Stackport itself, or something else), its subnets, how many slices of Docker's address pool it takes and how many containers are attached, plus how many more networks the pool can hold. Use it to see why a deploy cannot create a network, or what is using the address space.",
      annotations: READ_ONLY,
    },
    async () => {
      audit("stackport_list_docker_networks");
      try { return result(await listDockerNetworksView()); }
      catch (err) { return notFound(`Docker could not be read: ${err instanceof Error ? err.message : "unknown error"}`); }
    }
  );

  server.registerTool(
    "stackport_list_managed_domains",
    {
      title: "List managed domains",
      description: "The base domains Stackport manages (a project's hostname is a label on one, or the bare domain itself), which is the default, and how many hostnames use each. Use it to choose a managedDomain for stackport_set_instance_hostname.",
      annotations: READ_ONLY,
    },
    () => {
      audit("stackport_list_managed_domains");
      return result(listManagedDomainsView());
    }
  );

  server.registerTool(
    "stackport_get_instance_ingress_health",
    {
      title: "Get instance ingress health",
      description: "Whether nginx can reach each of one project's routed services right now: for every domain, whether the service's name resolves on the shared network and its port accepts a connection, with what to check when it does not. It says nothing about what the application answers.",
      inputSchema: { instanceId: z.number().int().positive() },
      annotations: READ_ONLY,
    },
    async ({ instanceId }) => {
      audit("stackport_get_instance_ingress_health", { instanceId });
      const view = await getInstanceIngressHealthView(instanceId);
      return view ? result(view) : notFound(`No instance with id ${instanceId}.`);
    }
  );

  registerSetupReadTools(server, token);
  registerActionStatusTools(server, token);
  registerDnsTools(server, token);
  if (token.scopes.includes("write")) {
    registerWriteTools(server, token);
    registerSetupWriteTools(server, token);
    registerOrganizationTools(server, token);
  }
  if (token.scopes.includes("logs")) registerLogTools(server, token);
  if (token.scopes.includes("action_logs")) registerActionLogTool(server, token);

  return server;
}

const router = Router();

// Per token, on top of the app's per-IP limit.
const perTokenLimiter = rateLimit({
  windowMs: 60_000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => `token:${req.apiToken?.id ?? "none"}`,
  message: { error: "Too many MCP requests for this token, try again shortly" },
});

router.post("/", requireApiToken("read"), perTokenLimiter, json({ limit: "256kb" }), async (req: Request, res: Response): Promise<void> => {
  const server = buildMcpServer(req.apiToken!);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

// Stateless: no server-initiated stream (GET) and no session to end (DELETE).
router.all("/", (_req: Request, res: Response): void => {
  res.status(405).set("Allow", "POST").json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed" },
    id: null,
  });
});

export default router;
