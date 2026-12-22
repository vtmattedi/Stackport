import { Router, Request, Response } from "express";
import { getDatabase } from "../../config/database";
import { requireAuth } from "../../modules/identity/middleware/session";
import { auditLog, logger } from "../../shared/logger";
import { getPrimaryInstance, getProjectRecord } from "../../modules/projects/instances";
import { createProject, updateProject, ProjectAdminError } from "../../modules/projects/operations";
import { createInstance, getProjectView as projectView, InstanceError, listInstanceViews, listProjectViews } from "../../modules/projects/instanceLifecycle";
import { destroyProject } from "../../modules/projects/destroy";
import { updateOrganizationBatch } from "../../modules/projects/organizationBatch";
import { publishProjectOrganization } from "../projectOrganizationUpdates";
import { actionRegistry, projectRepoKey } from "../../modules/actions/registry";
import { bindProjectToApp, candidatesForRepo, resolveAppRepository, unbindProjectFromApp, verifyRepositoryAccess } from "../../modules/github/binding";
import { GithubAppError } from "../../modules/github/app";
import { reserveDefaultHostnameIfEmpty } from "../../modules/ingress/managedDomains";
import { listProjectCertificates } from "../../modules/ingress/certificates/projectExports";
import { projectUsesProxyProtocol } from "../../modules/ingress/tcp";
import { setComposePolicyEnforced } from "../../modules/deployments/compose/enforcement";
import { healthChecker } from "../../modules/deployments/health";
import { runProjectNginxFlow } from "./instances";
import { queueInstanceFirstDeploy } from "../../modules/deployments/firstDeploy";

/**
 * Project-level routes: what the project owns (name, purpose, tags, group, repository binding, security policy) and its instance collection.
 * Everything that runs lives under /api/instances/:instanceId.
 */
const router = Router();

function projectIdOf(req: Request<{ projectId: string }>, res: Response): number | null {
  const id = Number(req.params.projectId);
  if (!Number.isInteger(id) || id < 1) { res.status(400).json({ error: "Invalid project id" }); return null; }
  return id;
}


function fail(res: Response, error: unknown): boolean {
  if (error instanceof ProjectAdminError) { res.status(error.statusCode).json({ error: error.message }); return true; }
  if (error instanceof InstanceError) { res.status(error.status).json({ error: error.message }); return true; }
  if (error instanceof GithubAppError) { res.status(error.status).json({ error: error.message }); return true; }
  return false;
}

router.get("/", requireAuth, (_req: Request, res: Response): void => {
  res.json(listProjectViews());
});

router.post("/organization/batch", requireAuth, (req: Request, res: Response): void => {
  try {
    const { updated, unchanged } = updateOrganizationBatch(req.body);
    if (updated.length > 0) {
      auditLog(req.user ?? "unknown", "project.organization.bulk", `${updated.length} projects`, "ok", { projects: updated.map(({ id, fields }) => ({ id, fields })) });
      publishProjectOrganization(updated.map(({ id }) => id), new Set(updated.filter(({ groupChanged }) => groupChanged).map(({ id }) => id)));
    }
    res.json({ updated: updated.map(({ id, fields }) => ({ id, fields })), unchanged });
  } catch (error) {
    if (!fail(res, error)) throw error;
  }
});

router.post("/", requireAuth, (req: Request, res: Response): void => {
  const deferDefaultHostname = req.body?.deferDefaultHostname === true;
  let created;
  try {
    const input = { ...(req.body as Record<string, unknown>) };
    // A project that deploys through the GitHub App is created from a repository the App can use, never a typed name.
    const app = input["githubApp"] as { installationId?: unknown; repositoryId?: unknown } | undefined;
    delete input["githubApp"];
    const repository = app ? resolveAppRepository(app.installationId, app.repositoryId) : null;
    if (repository) { input["githubRepo"] = repository.fullName; delete input["githubCredentialId"]; }
    created = getDatabase().transaction(() => {
      const result = createProject(input);
      if (deferDefaultHostname) {
        getDatabase().prepare("UPDATE projects SET import_pending = 1 WHERE id = ?").run(result.project.id);
        getDatabase().prepare("UPDATE project_instances SET deploy_trigger = 'manual' WHERE id = ?").run(result.instance.id);
      }
      if (repository) bindProjectToApp(result.instance.id, repository);
      return result;
    }).immediate();
  } catch (error) {
    if (!fail(res, error)) throw error;
    return;
  }
  const { instance } = created;
  healthChecker.schedule(instance);
  // With a default base domain, the primary reserves <name>.<domain> at once. It has no route until the Compose file says where it goes.
  try { if (!deferDefaultHostname) reserveDefaultHostnameIfEmpty(instance.id, instance.name); }
  catch (err) { logger.warn({ err, projectId: instance.projectId, instanceId: instance.id }, "domains: could not reserve a hostname for the new project"); }
  auditLog(req.user ?? "unknown", "project.create", instance.projectName, "ok", { projectId: instance.projectId, instanceId: instance.id });
  res.status(201).json(projectView(created.project.id));
  if (!deferDefaultHostname) void runProjectNginxFlow("project.create", instance);
});

router.get("/:projectId", requireAuth, (req: Request<{ projectId: string }>, res: Response): void => {
  const id = projectIdOf(req, res);
  if (id === null) return;
  const view = projectView(id);
  if (!view) { res.status(404).json({ error: "Project not found" }); return; }
  res.json(view);
});

router.patch("/:projectId", requireAuth, (req: Request<{ projectId: string }>, res: Response): void => {
  const id = projectIdOf(req, res);
  if (id === null) return;
  let result;
  try { result = updateProject(id, (req.body ?? {}) as Record<string, unknown>); }
  catch (error) { if (!fail(res, error)) throw error; return; }
  auditLog(req.user ?? "unknown", "project.update", result.project.name, "ok", { projectId: id });
  if (result.organizationChanged) publishProjectOrganization([id], new Set(result.groupChanged ? [id] : []));
  res.json(projectView(id));
});

/** Permanently deletes the project and every instance it has: containers, volumes, checkouts, domains, history. */
router.delete("/:projectId", requireAuth, async (req: Request<{ projectId: string }>, res: Response): Promise<void> => {
  const id = projectIdOf(req, res);
  if (id === null) return;
  const project = getProjectRecord(id);
  if (!project) { res.status(404).json({ error: "Project not found" }); return; }
  const instances = listInstanceViews(id);
  for (const instance of instances) {
    const current = actionRegistry.get(projectRepoKey(instance.id));
    if (current?.status === "running") {
      res.status(409).json({ error: current.kind === "move" ? "This project is being moved to another instance. Abort the move first." : `Wait for the action running on ${instance.name} to finish.`, code: current.kind === "move" ? "project-moving" : "busy" });
      return;
    }
  }
  const destroyed = await destroyProject(id);
  if (!destroyed.ok) { res.status(502).json({ error: destroyed.error }); return; }
  auditLog(req.user ?? "unknown", "project.delete", project.name, "ok", { projectId: id, instances: instances.length });
  res.status(204).send();
  for (const instance of instances) void runProjectNginxFlow("project.delete", { id: instance.id, name: instance.name });
});

function setFavorite(req: Request<{ projectId: string }>, res: Response, favorite: boolean): void {
  const id = projectIdOf(req, res);
  if (id === null) return;
  const project = getProjectRecord(id);
  if (!project) { res.status(404).json({ error: "Project not found" }); return; }
  getDatabase().prepare("UPDATE projects SET favorite = ?, updated_at = ? WHERE id = ?").run(favorite ? 1 : 0, new Date().toISOString(), id);
  auditLog(req.user ?? "unknown", favorite ? "project.favorite" : "project.unfavorite", project.name, "ok", { projectId: id });
  res.json(projectView(id));
}
router.post("/:projectId/favorite", requireAuth, (req: Request<{ projectId: string }>, res: Response): void => setFavorite(req, res, true));
router.post("/:projectId/unfavorite", requireAuth, (req: Request<{ projectId: string }>, res: Response): void => setFavorite(req, res, false));

router.get("/:projectId/instances", requireAuth, (req: Request<{ projectId: string }>, res: Response): void => {
  const id = projectIdOf(req, res);
  if (id === null) return;
  if (!getProjectRecord(id)) { res.status(404).json({ error: "Project not found" }); return; }
  res.json(listInstanceViews(id));
});

/** Adds a secondary instance and queues its first deploy. A failed first deploy leaves an instance the operator can fix or delete. */
router.post("/:projectId/instances", requireAuth, (req: Request<{ projectId: string }>, res: Response): void => {
  const id = projectIdOf(req, res);
  if (id === null) return;
  let instance;
  try { instance = createInstance(id, (req.body ?? {}) as Record<string, unknown>); }
  catch (error) { if (!fail(res, error)) throw error; return; }
  auditLog(req.user ?? "unknown", "instance.create", instance.name, "ok", { projectId: id, instanceId: instance.id, branch: instance.desiredBranch });
  const deploy = queueInstanceFirstDeploy(instance.id, req.user ?? "unknown");
  res.status(201).json({ ...instance, firstDeploy: deploy });
  if (instance.domains.length) void runProjectNginxFlow("instance.create", instance);
});

/** Moves a project between a token and the GitHub App. Moving to the App first proves, with a real call, that the App can read the repository; the token stays, so moving back loses nothing. */
router.put("/:projectId/github-auth", requireAuth, async (req: Request<{ projectId: string }>, res: Response): Promise<void> => {
  const id = projectIdOf(req, res);
  if (id === null) return;
  const project = getProjectRecord(id);
  const primary = getPrimaryInstance(id);
  if (!project || !primary) { res.status(404).json({ error: "Project not found" }); return; }
  for (const instance of listInstanceViews(id)) {
    if (actionRegistry.get(projectRepoKey(instance.id))?.status === "running") { res.status(409).json({ error: "An action is running for this project. Try again when it has finished." }); return; }
  }
  const mode: unknown = req.body?.mode;
  try {
    if (mode === "token") {
      unbindProjectFromApp(primary.id);
      auditLog(req.user ?? "unknown", "project.github-auth", String(id), "ok", { mode: "token" });
      res.json({ githubAuthMode: null });
      return;
    }
    if (mode !== "app") { res.status(400).json({ error: "mode must be \"app\" or \"token\"" }); return; }
    if (!project.githubRepo) { res.status(400).json({ error: "This project has no GitHub repository." }); return; }
    let installationId: unknown = req.body?.installationId;
    let repositoryId: unknown = req.body?.repositoryId;
    if (installationId === undefined || repositoryId === undefined) {
      const matches = candidatesForRepo(project.githubRepo);
      if (matches.length === 0) { res.status(404).json({ error: `No connected installation can use ${project.githubRepo}. Install the App on its owner and connect the account in Settings > Source control.` }); return; }
      if (matches.length > 1) { res.status(409).json({ error: `More than one installation can use ${project.githubRepo}. Choose one.`, candidates: matches.map((m) => ({ installationId: m.installationId, repositoryId: m.repositoryId })) }); return; }
      installationId = matches[0].installationId;
      repositoryId = matches[0].repositoryId;
    }
    const repository = resolveAppRepository(installationId, repositoryId);
    if (repository.fullName.toLowerCase() !== project.githubRepo.toLowerCase()) { res.status(400).json({ error: `That repository is ${repository.fullName}, not ${project.githubRepo}.` }); return; }
    await verifyRepositoryAccess(repository);
    bindProjectToApp(primary.id, repository);
    auditLog(req.user ?? "unknown", "project.github-auth", String(id), "ok", { mode: "app", installationId: repository.installationId });
    res.json({ githubAuthMode: "app", githubInstallationId: repository.installationId, githubRepositoryId: repository.repositoryId });
  } catch (err) {
    if (!fail(res, err)) throw err;
  }
});

/** Rejects (true) or only warns about (false) resolved-config policy violations for every instance of the project; applies on each one's next deploy. */
router.put("/:projectId/compose-policy-enforcement", requireAuth, (req: Request<{ projectId: string }>, res: Response): void => {
  const id = projectIdOf(req, res);
  if (id === null) return;
  const enforced: unknown = req.body?.enforced;
  if (typeof enforced !== "boolean") { res.status(400).json({ error: "enforced must be true or false" }); return; }
  if (!getProjectRecord(id)) { res.status(404).json({ error: "Project not found" }); return; }
  if (!enforced && listInstanceViews(id).some((i) => projectUsesProxyProtocol(i.id) || listProjectCertificates(i.id).length > 0)) {
    res.status(409).json({ error: "PROXY protocol and managed certificates require Compose policy enforcement." }); return;
  }
  setComposePolicyEnforced(id, enforced);
  auditLog(req.user ?? "unknown", "project.compose-policy-enforcement", String(id), "ok", { enforced });
  res.json({ composePolicyEnforced: enforced });
});

/** Turns the hardened container defaults on or off for every instance of the project; they take effect on each one's next deploy. */
router.put("/:projectId/hardening", requireAuth, (req: Request<{ projectId: string }>, res: Response): void => {
  const id = projectIdOf(req, res);
  if (id === null) return;
  const enabled: unknown = req.body?.enabled;
  if (typeof enabled !== "boolean") { res.status(400).json({ error: "enabled must be true or false" }); return; }
  if (!getProjectRecord(id)) { res.status(404).json({ error: "Project not found" }); return; }
  getDatabase().prepare("UPDATE projects SET hardened_defaults = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(enabled ? 1 : 0, id);
  auditLog(req.user ?? "unknown", "project.hardening", String(id), "ok", { enabled });
  res.json({ hardenedDefaults: enabled });
});

export default router;
