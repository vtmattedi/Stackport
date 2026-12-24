import { createHmac, randomBytes } from "crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { getDatabase } from "../../config/database";
import { actionRegistry, projectRepoKey, projectSslKey } from "../../modules/actions/registry";
import { getProjectBranches } from "../../modules/automation/githubPolling";
import { validateDomainRoute } from "../../modules/deployments/domainRoute";
import { getProjectComposeEnvFiles, getProjectComposeVariables, getProjectIngressTargets, scanComposeFiles, validateComposeFileChoice } from "../../modules/deployments/operations";
import { getInstance, getProjectRecord } from "../../modules/projects/instances";
import { inspectRepository, resolveAppRepository } from "../../modules/github/binding";
import type { ApiToken } from "../../modules/identity/apiTokens";
import { addProjectDomain, ensureDomainAvailable, getProjectDomain, listProjectDomains, parseDomainName, ProjectDomainError, removeProjectDomain, setProjectDomainRoute, setProjectDomainSsl, type ProjectDomain } from "../../modules/ingress/domains";
import { startProjectDomainRemoval, startProjectDomainRoute } from "../../modules/ingress/hostnameOps";
import { createInstance, InstanceError, listInstanceViews, type InstanceView } from "../../modules/projects/instanceLifecycle";
import { queueInstanceFirstDeploy } from "../../modules/deployments/firstDeploy";
import { destroyInstance, destroyProject } from "../../modules/projects/destroy";
import { isValidBranchName } from "../../modules/projects/branchName";
import { deleteProjectEnvFile, EnvFileUnreadableError, listProjectEnvFiles, normalizeEnvRelativePath, parseEnvVariables, patchProjectEnvFile, projectEnvOwner, SharedProjectEnvError } from "../../modules/projects/envFiles";
import { ProjectAdminError, updateInstance } from "../../modules/projects/operations";
import type { InstanceContext, ProjectRecord } from "../../modules/projects/types";
import { projectRepoDir } from "../../modules/projects/workspace";
import { base32Encode } from "../../shared/base32";
import { auditLog } from "../../shared/logger";
import { confirmationOwner, confirmations, mayActOn } from "./writeTools";

const projectInput = { instanceId: z.number().int().positive() };
const writeInput = { ...projectInput, confirmationId: z.string().uuid().optional() };
const projectWriteInput = { projectId: z.number().int().positive(), confirmationId: z.string().uuid().optional() };
const branch = z.string().max(200).refine(isValidBranchName, "Choose a valid Git branch.");
const envPath = z.string().max(512).describe("Path relative to the checkout, ending in .env.");
const envKey = z.string().max(256).regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
const routeInput = { service: z.string().min(1).max(255), containerPort: z.number().int().min(1).max(65535) };
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const destructive = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
const bindingKey = randomBytes(32);

class SetupError extends Error {}

function data(payload: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], structuredContent: payload };
}

function error(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

function scopedProject(token: ApiToken, instanceId: number): InstanceContext | null {
  const project = getInstance(instanceId);
  return project && mayActOn(token, project) ? project : null;
}

function instanceView(instance: InstanceView) {
  const domain = instance.domains[0];
  const url = domain ? new URL(`${domain.useSsl ? "https" : "http"}://${domain.domain}`).href : null;
  return { instanceId: instance.id, projectId: instance.projectId, name: instance.instanceName, isPrimary: instance.isPrimary, branch: instance.desiredBranch, environment: instance.classification?.environment ?? null, envMode: instance.envMode, deployTrigger: instance.deployTrigger, commentOnPullRequest: instance.commentOnPullRequest, domainId: domain?.id ?? null, url };
}

function scopedProjectRecord(token: ApiToken, projectId: number): ProjectRecord | null {
  const project = getProjectRecord(projectId);
  return project && mayActOn(token, project) ? project : null;
}

function envMetadata(instanceId: number) {
  return listProjectEnvFiles(instanceId).map(({ relativePath, unreadable, variables }) => ({
    relativePath, unreadable, keys: variables.map(({ key }) => key),
  }));
}

function checkedEnvPath(project: InstanceContext, requested: string): string {
  const path = normalizeEnvRelativePath(requested);
  if (!path) throw new SetupError("Provide a valid relative path ending in .env.");
  if (projectEnvOwner(project.id) !== project.id) throw new SharedProjectEnvError();
  return path;
}

export function registerSetupReadTools(server: McpServer, token: ApiToken): void {
  server.registerTool("stackport_get_instance_setup", {
    title: "Get instance setup",
    description: "One instance's branch, env mode, its project's other instances with their instanceIds and domains, managed env file paths and key names, Compose inputs and declared ingress targets, and domain IDs and routes. Pull the repository to inspect its Compose file.",
    inputSchema: projectInput,
    annotations: readOnly,
  }, async ({ instanceId }) => {
    const project = scopedProject(token, instanceId);
    if (!project) return error("Instance not found.");
    const ownerId = projectEnvOwner(instanceId);
    const canReadEnv = ownerId === instanceId || scopedProject(token, ownerId) !== null;
    let compose: object | null = null;
    if (project.composeFile) {
      const [targets, files, variables] = await Promise.allSettled([
        getProjectIngressTargets(instanceId),
        getProjectComposeEnvFiles(instanceId),
        canReadEnv ? getProjectComposeVariables(instanceId) : Promise.resolve([]),
      ]);
      compose = {
        targets: targets.status === "fulfilled" ? targets.value : null,
        envFileReferences: files.status === "fulfilled" ? files.value : null,
        variables: variables.status === "fulfilled" ? variables.value : null,
        ...(targets.status === "rejected" ? { routingHint: "Compose targets could not be resolved. Check the selected file and required env variables." } : {}),
      };
    }
    return data({
      instanceId,
      projectId: project.projectId,
      isPrimary: project.isPrimary,
      envMode: project.envMode,
      branch: project.desiredBranch,
      composeFile: project.composeFile,
      composeFiles: project.availableComposeFiles,
      compose,
      env: { shared: ownerId !== instanceId, ownerInstanceId: canReadEnv ? ownerId : null, files: canReadEnv ? envMetadata(instanceId) : null },
      domains: listProjectDomains(instanceId),
      instances: listInstanceViews(project.projectId).map(instanceView),
    });
  });

  server.registerTool("stackport_list_instance_branches", {
    title: "List repository branches",
    description: "List branches and their latest commit IDs for the GitHub repository an instance deploys from.",
    inputSchema: { ...projectInput, refresh: z.boolean().optional() },
    annotations: readOnly,
  }, async ({ instanceId, refresh }) => {
    const project = scopedProject(token, instanceId);
    if (!project) return error("Instance not found.");
    try {
      const branches = await getProjectBranches(project, { refresh });
      return data({ branches: branches.map(({ name, sha }) => ({ name, sha })) });
    } catch {
      return error("Could not fetch branches. Check the project's GitHub connection.");
    }
  });

  server.registerTool("stackport_inspect_instance_repository", {
    title: "Inspect project repository",
    description: "Inspect a GitHub App project's branch before pulling it. Returns Compose filenames and variable names from an example env file.",
    inputSchema: { ...projectInput, branch: branch.optional() },
    annotations: readOnly,
  }, async ({ instanceId, branch: requested }) => {
    const project = scopedProject(token, instanceId);
    if (!project) return error("Instance not found.");
    if (project.githubAuthMode !== "app") return error("This project needs a GitHub App connection.");
    try {
      const repository = resolveAppRepository(project.githubInstallationId, project.githubRepositoryId);
      const selected = requested ?? project.desiredBranch ?? repository.defaultBranch;
      if (!selected) return error("Choose a branch to inspect.");
      return data({ branch: selected, ...await inspectRepository(repository, selected) });
    } catch {
      return error("Could not inspect the repository. Check the GitHub connection and branch.");
    }
  });
}

interface Change {
  summary: string;
  subject?: string | number;
  apply(): Record<string, unknown>;
}

function requireIdleCheckout(instanceId: number): void {
  if (actionRegistry.get(projectRepoKey(instanceId))?.status === "running") {
    throw new SetupError("An action is already running for this instance. Try again once it finishes.");
  }
}

function applyDomain(domain: ProjectDomain, actor: string) {
  const action = startProjectDomainRoute(domain, actor);
  if (!action) throw new SetupError("A domain action is already running.");
  return { domain, actionId: action.id };
}

export function registerSetupWriteTools(server: McpServer, token: ApiToken): void {
  const actor = `token:${token.name}#${token.id}`;
  async function change<I extends { instanceId: number; confirmationId?: string }>(
    tool: string, input: I, plan: (project: InstanceContext) => Change | Promise<Change>,
  ): Promise<CallToolResult> {
    const { instanceId, confirmationId, ...args } = input;
    return run(tool, instanceId, confirmationId, args, () => scopedProject(token, instanceId), plan, "Instance not found.", { tokenId: token.id, instanceId });
  }

  async function changeProject<I extends { projectId: number; confirmationId?: string }>(
    tool: string, input: I, plan: (project: ProjectRecord) => Change | Promise<Change>,
  ): Promise<CallToolResult> {
    const { projectId, confirmationId, ...args } = input;
    return run(tool, projectId, confirmationId, args, () => scopedProjectRecord(token, projectId), plan, "Project not found.", { tokenId: token.id, projectId });
  }

  async function run<S extends { groupName: string | null }>(
    tool: string, instanceId: number, confirmationId: string | undefined, args: object, find: () => S | null,
    plan: (subject: S) => Change | Promise<Change>, notFound: string, target: Record<string, unknown>,
  ): Promise<CallToolResult> {
    const project = find();
    if (!project) return error(notFound);
    const owner = confirmationOwner(token);
    try {
      const prepared = await plan(project);
      // Bind the arguments and resolved target without retaining submitted env values.
      const configuration = createHmac("sha256", bindingKey)
        .update(JSON.stringify([tool, project.groupName, args, prepared.subject])).digest("hex");
      if (!confirmationId) {
        const { id, expiresAt } = confirmations.issue(owner, "setup", instanceId, { configuration });
        auditLog(actor, "mcp.write.preview", tool, "ok", target);
        return data({ requiresConfirmation: true, summary: prepared.summary, confirmationId: id, expiresAt: new Date(expiresAt).toISOString() });
      }
      if (!confirmations.consume(confirmationId, owner, "setup", instanceId, { configuration })) {
        return error("Confirmation is invalid or expired. Preview the change again.");
      }
      // Recheck scope after plans that inspect the checkout asynchronously.
      if (!find()) return error(notFound);
      const result = await prepared.apply();
      auditLog(actor, "mcp.write", tool, "ok", target);
      return data(result);
    } catch (err) {
      auditLog(actor, "mcp.write", tool, "fail", target);
      if (err instanceof SetupError || err instanceof ProjectAdminError || err instanceof InstanceError ||
        err instanceof ProjectDomainError || err instanceof EnvFileUnreadableError || err instanceof SharedProjectEnvError) return error(err.message);
      return error("Stackport could not complete the change.");
    }
  }

  const setEnv = "stackport_set_instance_env_file";
  server.registerTool(setEnv, {
    title: "Edit managed env file (destructive)",
    description: "DESTRUCTIVE: creates a managed env file or sets and removes individual keys. Other keys are preserved. Responses omit all values. Preview the change first, then confirm it with the same arguments.",
    inputSchema: {
      ...writeInput, relativePath: envPath,
      variables: z.array(z.object({ key: envKey, value: z.string().max(131072) })).max(200).optional(),
      removeKeys: z.array(envKey).max(200).optional(),
    },
    annotations: destructive,
  }, (input) => change(setEnv, input, (project) => {
    const relativePath = checkedEnvPath(project, input.relativePath);
    const variables = parseEnvVariables(input.variables ?? []);
    const removeKeys = input.removeKeys ?? [];
    if (!variables || variables.some(({ key }) => removeKeys.includes(key))) throw new SetupError("Use distinct keys, single-line values, and a separate list of keys to remove.");
    if (!variables.length && !removeKeys.length) throw new SetupError("Provide keys to set or remove.");
    return {
      summary: `Edit ${relativePath} for "${project.name}". Set: ${variables.map(({ key }) => key).join(", ") || "none"}. Remove: ${removeKeys.join(", ") || "none"}.`,
      apply: () => {
        patchProjectEnvFile(project.id, relativePath, variables, removeKeys);
        return { ok: true };
      },
    };
  }));

  const deleteEnv = "stackport_delete_instance_env_file";
  server.registerTool(deleteEnv, {
    title: "Delete managed env file (destructive)",
    description: "DESTRUCTIVE: delete a managed env file and all its stored keys. The next deploy reconciles the copy on disk. Preview first, then confirm.",
    inputSchema: { ...writeInput, relativePath: envPath },
    annotations: destructive,
  }, (input) => change(deleteEnv, input, (project) => {
    const relativePath = checkedEnvPath(project, input.relativePath);
    const file = listProjectEnvFiles(project.id).find((candidate) => candidate.relativePath === relativePath);
    if (!file) throw new SetupError("Managed env file not found.");
    return {
      summary: `Delete ${relativePath} and all its keys from "${project.name}".`,
      subject: file.id,
      apply: () => {
        if (!deleteProjectEnvFile(file.id, project.id)) throw new SetupError("Managed env file not found.");
        return { ok: true };
      },
    };
  }));

  const generateEnv = "stackport_generate_instance_env_value";
  server.registerTool(generateEnv, {
    title: "Generate and save an env value (destructive)",
    description: "DESTRUCTIVE: generate a cryptographically random value and write it directly to a managed env file key. Size is bytes before encoding. A confirmed write returns only success. Preview first, then confirm with the same arguments.",
    inputSchema: {
      ...writeInput, relativePath: envPath, key: envKey,
      // Four bytes produce at least six characters in every format, the minimum the log masker covers.
      size: z.number().int().min(4).max(65536).describe("Number of random bytes to encode (4–65536)."),
      format: z.enum(["hex", "b32", "b64", "b64url"]).describe("Encoding. Base32 and Base64url omit padding."),
    },
    annotations: destructive,
  }, (input) => change(generateEnv, input, (project) => {
    const relativePath = checkedEnvPath(project, input.relativePath);
    return {
      summary: `Generate ${input.size} random bytes in ${input.format} and save them to ${input.key} in ${relativePath} for "${project.name}". Any existing value for this key will be replaced.`,
      apply: () => {
        const bytes = randomBytes(input.size);
        const encoding = input.format === "b64" ? "base64" : input.format === "b64url" ? "base64url" : "hex";
        const value = input.format === "b32" ? base32Encode(bytes) : bytes.toString(encoding);
        patchProjectEnvFile(project.id, relativePath, [{ key: input.key, value }]);
        return { ok: true };
      },
    };
  }));

  const setBranch = "stackport_set_instance_branch";
  server.registerTool(setBranch, {
    title: "Set instance branch (destructive)",
    description: "DESTRUCTIVE: saves the branch an instance deploys from, for its future pulls and deploys. Branches are mutable and several instances may use the same one. Preview first, then confirm.",
    inputSchema: { ...writeInput, branch },
    annotations: destructive,
  }, (input) => change(setBranch, input, (project) => {
    if (project.sourceType !== "github") throw new SetupError("Only GitHub projects have a branch.");
    return {
      summary: `Set the branch of instance "${project.name}" to ${input.branch}.`,
      apply: () => {
        requireIdleCheckout(project.id);
        const updated = updateInstance(project.id, { desiredBranch: input.branch }).instance;
        return { instanceId: updated.id, branch: updated.desiredBranch };
      },
    };
  }));

  const createTool = "stackport_create_instance";
  server.registerTool(createTool, {
    title: "Create instance (destructive)",
    description: "DESTRUCTIVE: adds a secondary instance to a GitHub project and immediately queues its first deploy, which builds and runs the branch on this host. The instance gets its own checkout, containers, volumes and env, copied from the primary only where portable (no domains, secrets or IDs). name defaults to the branch. envMode independent (default) gives it its own env files; shared_primary reads the primary's env files live and read-only, so a change there reaches both. generateHostname reserves a URL from the default base domain; without it the instance has no URL. A failed first deploy leaves an instance you can fix, redeploy or delete. Use the returned instanceId with the instance tools. Preview first, then confirm.",
    inputSchema: {
      ...projectWriteInput, branch,
      name: z.string().min(1).max(80).optional(),
      environment: z.string().max(64).optional().describe("Such as \"staging\". Empty for none."),
      envMode: z.enum(["independent", "shared_primary"]).optional(),
      deployTrigger: z.enum(["poller", "webhook", "manual"]).optional(),
      generateHostname: z.boolean().optional(),
      commentOnPullRequest: z.boolean().optional(),
    },
    annotations: destructive,
  }, (input) => changeProject(createTool, input, (project) => ({
    summary: `Add an instance of ${input.branch} to "${project.name}" (${input.envMode ?? "independent"} env${input.generateHostname ? ", with a generated hostname" : ", no hostname"}) and deploy it now.${input.commentOnPullRequest ? " Post the URL to its GitHub pull request once it is live." : ""}`,
    apply: () => {
      const { environment, ...rest } = input;
      const created = createInstance(project.id, { ...rest, environment: environment === "" ? null : environment });
      const action = queueInstanceFirstDeploy(created.id, actor);
      return { ...instanceView(created), firstDeploy: action ? { actionId: action.id } : { warning: "Created, but another action held the instance, so its first deploy did not start. Deploy it with stackport_deploy_instance." } };
    },
  })));

  const updateTool = "stackport_update_instance";
  server.registerTool(updateTool, {
    title: "Update instance (destructive)",
    description: "DESTRUCTIVE: changes an instance's own settings: its name, environment classification (empty clears it), health check endpoint and interval. Branch, Compose file, env and domains have their own tools. Project-wide settings are changed with the project tools. Preview first, then confirm.",
    inputSchema: {
      ...writeInput,
      name: z.string().min(1).max(80).optional(),
      environment: z.string().max(64).optional(),
      healthCheckEndpoint: z.string().max(512).optional(),
      healthCheckIntervalS: z.number().int().min(0).max(86400).optional().describe("Seconds between checks, at least 30. 0 checks only after a deploy."),
    },
    annotations: destructive,
  }, (input) => change(updateTool, input, (project) => {
    const { instanceId: _id, confirmationId: _confirmation, ...patch } = input;
    // eslint-disable-next-line security/detect-object-injection -- the keys are the patch's own, validated by the tool schema.
    const fields = Object.keys(patch).filter((key) => (patch as Record<string, unknown>)[key] !== undefined);
    if (fields.length === 0) throw new SetupError("Give at least one setting to change.");
    return {
      summary: `Change ${fields.join(", ")} of instance "${project.name}".`,
      apply: () => {
        const updated = updateInstance(project.id, { ...patch, ...(patch.environment === "" ? { environment: null } : {}) }).instance;
        return { instanceId: updated.id, name: updated.instanceName, environment: updated.classification?.environment ?? null };
      },
    };
  }));

  const deleteInstanceTool = "stackport_delete_instance";
  server.registerTool(deleteInstanceTool, {
    title: "Delete instance (destructive)",
    description: "DESTRUCTIVE and permanent: removes a secondary instance with its containers, volumes, checkout, domains, certificates and history. There is no retain-data option. The primary instance cannot be deleted on its own; delete its project instead. confirmName must repeat the instance's name exactly. Preview first, then confirm.",
    inputSchema: { ...writeInput, confirmName: z.string().min(1).max(200).describe("The instance's name, typed out in full.") },
    annotations: destructive,
  }, (input) => change(deleteInstanceTool, input, (project) => {
    if (project.isPrimary) throw new SetupError("The primary instance is permanent. Delete the project to remove it.");
    if (input.confirmName.trim() !== project.instanceName) throw new SetupError(`confirmName must be exactly "${project.instanceName}". Nothing was changed.`);
    return {
      summary: `Permanently delete instance "${project.name}": its containers, volumes, checkout, domains and history are removed and cannot be recovered.`,
      apply: () => {
        requireIdleCheckout(project.id);
        const started = actionRegistry.tryStart(projectRepoKey(project.id), "instance-remove", undefined, async () => {
          const result = await destroyInstance(project.id);
          auditLog(actor, "mcp.write.instance-delete.finished", String(project.id), result.ok ? "ok" : "fail", { projectId: project.projectId });
          return { ok: result.ok, output: result.ok ? "Instance removed." : result.error };
        });
        if (!started) throw new SetupError("Another action is running for this instance. Try again when it has finished.");
        return { started: true, actionId: started.id, instanceId: project.id, note: "The instance is being removed in the background." };
      },
    };
  }));

  const deleteProjectTool = "stackport_delete_project";
  server.registerTool(deleteProjectTool, {
    title: "Delete project (destructive)",
    description: "DESTRUCTIVE and permanent: removes the project and every instance it has, with all containers, volumes, checkouts, domains and history. confirmName must repeat the project's name exactly. Preview first, then confirm.",
    inputSchema: { ...projectWriteInput, confirmName: z.string().min(1).max(200).describe("The project's name, typed out in full.") },
    annotations: destructive,
  }, (input) => changeProject(deleteProjectTool, input, (project) => {
    if (input.confirmName.trim() !== project.name) throw new SetupError(`confirmName must be exactly "${project.name}". Nothing was changed.`);
    const instances = listInstanceViews(project.id);
    return {
      summary: `Permanently delete project "${project.name}" and its ${instances.length} instance${instances.length === 1 ? "" : "s"} (${instances.map((i) => i.instanceName).join(", ")}): all containers, volumes, checkouts, domains and history are removed and cannot be recovered.`,
      apply: () => {
        for (const instance of instances) requireIdleCheckout(instance.id);
        void destroyProject(project.id).then((result) => auditLog(actor, "mcp.write.project-delete.finished", String(project.id), result.ok ? "ok" : "fail"));
        return { started: true, projectId: project.id, note: "The project is being removed in the background." };
      },
    };
  }));

  const selectCompose = "stackport_set_instance_compose_file";
  server.registerTool(selectCompose, {
    title: "Set instance Compose file (destructive)",
    description: "DESTRUCTIVE: select a Compose file from the root of the current checkout for future deployments. Pull the branch first. Preview first, then confirm.",
    inputSchema: { ...writeInput, composeFile: z.string().min(1).max(256) },
    annotations: destructive,
  }, (input) => change(selectCompose, input, async (project) => {
    requireIdleCheckout(project.id);
    const candidates = await scanComposeFiles(projectRepoDir(project));
    const composeFile = validateComposeFileChoice(input.composeFile, candidates);
    if (!composeFile) throw new SetupError("Choose a Compose file from the current checkout. Use stackport_get_instance_setup to list the files.");
    return {
      summary: `Use ${composeFile} for "${project.name}" on its next deployment.`,
      apply: () => {
        requireIdleCheckout(project.id);
        getDatabase().prepare("UPDATE project_instances SET compose_file = ?, updated_at = ? WHERE id = ?").run(composeFile, new Date().toISOString(), project.id);
        return { instanceId: project.id, composeFile };
      },
    };
  }));

  const addDomain = "stackport_add_instance_domain";
  server.registerTool(addDomain, {
    title: "Add instance domain (destructive)",
    description: "DESTRUCTIVE: add a full hostname and route it to a declared Compose service and port. Enables HTTPS and redirects HTTP by default. Point DNS at this Stackport instance for certificate issuance. Preview first, then confirm.",
    inputSchema: { ...writeInput, ...routeInput, domain: z.string().min(1).max(253), allowHttp: z.boolean().optional() },
    annotations: destructive,
  }, (input) => change(addDomain, input, async (project) => {
    const domain = parseDomainName(input.domain);
    if (!domain) throw new SetupError("Choose a valid hostname.");
    ensureDomainAvailable(domain);
    const route = await validateDomainRoute(project, input.service, input.containerPort);
    if (!route.ok) throw new SetupError(route.error);
    const useSsl = input.allowHttp !== true;
    return {
      summary: `Add ${domain} to "${project.name}" and route it to ${route.service}:${route.containerPort} over ${useSsl ? "HTTPS" : "HTTP"}.`,
      apply: () => {
        requireIdleCheckout(project.id);
        return applyDomain(addProjectDomain(project.id, domain, useSsl, route.service, route.containerPort), actor);
      },
    };
  }));

  const setRoute = "stackport_set_instance_domain_route";
  server.registerTool(setRoute, {
    title: "Set instance domain route (destructive)",
    description: "DESTRUCTIVE: route an existing domain ID to a declared Compose service and port. Set allowHttp to change the protocol, or omit it to keep the existing setting. On an HTTPS route without a usable certificate, this requests one. Preview first, then confirm.",
    inputSchema: { ...writeInput, ...routeInput, domainId: z.number().int().positive(), allowHttp: z.boolean().optional() },
    annotations: destructive,
  }, (input) => change(setRoute, input, async (project) => {
    const domain = getProjectDomain(project.id, input.domainId);
    if (!domain) throw new SetupError("Domain not found for this instance.");
    if (actionRegistry.get(projectSslKey(project.id, domain.id))?.status === "running") throw new SetupError("A domain action is already running.");
    const route = await validateDomainRoute(project, input.service, input.containerPort);
    if (!route.ok) throw new SetupError(route.error);
    const useSsl = input.allowHttp === undefined ? domain.useSsl : !input.allowHttp;
    return {
      summary: `Route ${domain.domain} to ${route.service}:${route.containerPort} over ${useSsl ? "HTTPS" : "HTTP"}.`,
      subject: `${domain.domain}|${useSsl}`,
      apply: () => {
        requireIdleCheckout(project.id);
        if (actionRegistry.get(projectSslKey(project.id, domain.id))?.status === "running") throw new SetupError("A domain action is already running.");
        const updated = getDatabase().transaction(() => {
          if (input.allowHttp !== undefined) setProjectDomainSsl(project.id, domain.id, useSsl);
          return setProjectDomainRoute(project.id, domain.id, route.service, route.containerPort);
        }).immediate();
        if (!updated) throw new SetupError("Domain not found for this instance.");
        return applyDomain(updated, actor);
      },
    };
  }));

  const removeDomain = "stackport_remove_instance_domain";
  server.registerTool(removeDomain, {
    title: "Remove instance domain (destructive)",
    description: "DESTRUCTIVE: remove a hostname (URL) from a project. The project stops answering on it as soon as nginx is rewritten, and anything that links to it breaks; its DNS record and certificate are left alone. A project's other hostnames are untouched. Needs explicit confirmation twice over: confirmDomain must repeat the exact hostname being removed (see stackport_get_instance_setup for domain IDs), and the first call only previews and returns a confirmationId to send, with the same arguments, in a second call.",
    inputSchema: { ...writeInput, domainId: z.number().int().positive(), confirmDomain: z.string().min(1).max(253).describe("The hostname being removed, typed out in full, to show the right one was chosen.") },
    annotations: destructive,
  }, (input) => change(removeDomain, input, (project) => {
    const domain = getProjectDomain(project.id, input.domainId);
    if (!domain) throw new SetupError("Domain not found for this instance.");
    if (input.confirmDomain.trim().toLowerCase() !== domain.domain.toLowerCase()) {
      throw new SetupError(`confirmDomain must be exactly "${domain.domain}" to remove that hostname. Nothing was changed.`);
    }
    if (actionRegistry.get(projectSslKey(project.id, domain.id))?.status === "running") throw new SetupError("A domain action is already running.");
    const others = listProjectDomains(project.id).filter((candidate) => candidate.id !== domain.id).length;
    return {
      summary: `Remove ${domain.domain} from "${project.name}". It stops answering on that URL once nginx is rewritten.${others === 0 ? " This is its only hostname, so the project will have no URL." : ` ${others} other hostname${others === 1 ? "" : "s"} stay.`} Its DNS record and certificate are left in place.`,
      subject: `${domain.id}|${domain.domain}`,
      apply: () => {
        requireIdleCheckout(project.id);
        if (!removeProjectDomain(project.id, domain.id)) throw new SetupError("Domain not found for this instance.");
        const action = startProjectDomainRemoval(domain);
        return { removed: domain.domain, instanceId: project.id, ...(action ? { actionId: action.id } : { warning: "Removed, but another action holds the project, so nginx was not rewritten yet. It is rewritten on the next deploy or route change." }) };
      },
    };
  }));
}
