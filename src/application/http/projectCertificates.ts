import { Router, type Request, type Response } from "express";
import { requireAuth } from "../../modules/identity/middleware/session";
import { isComposePolicyEnforced, resolveComposeConfigDetailed } from "../../modules/deployments/operations";
import { getInstance } from "../../modules/projects/instances";
import { validateCertificateMounts } from "../../modules/deployments/compose/projectCertificates";
import { expectedComposeProjectName, projectRepoDir } from "../../modules/projects/workspace";
import {
  bindingMounted, certificateConsumers, certificateRestoreSuggestions, cleanupProjectCertificates, createProjectCertificate, dismissCertificateSuggestion, listProjectCertificates,
  markCertificateRemoving, parseCertificateConsumers, reconcileProjectCertificate, runningCertificateMounts, updateCertificateConsumers,
} from "../../modules/ingress/certificates/projectExports";
import { auditLog, logger } from "../../shared/logger";
import { actionRegistry, projectRepoKey } from "../../modules/actions/registry";

const router = Router();

function background(task: Promise<void>, projectId: number): void {
  void task.catch(() => logger.warn({ projectId }, "project certificate action failed"));
}

function projectFor(req: Request, res: Response) {
  const project = getInstance(Number(req.params["id"]));
  if (!project) res.status(404).json({ error: "Project not found." });
  return project;
}

function bindingFor(req: Request, res: Response, projectId: number) {
  const binding = listProjectCertificates(projectId).find(({ id }) => id === Number(req.params["certificateId"]));
  if (!binding) res.status(404).json({ error: "Managed certificate not found." });
  return binding;
}

async function validatedConsumers(project: NonNullable<ReturnType<typeof getInstance>>, input: unknown, except?: number) {
  if (!isComposePolicyEnforced(project.id)) throw new Error("Managed certificates require Compose policy enforcement.");
  if (!project.composeFile) throw new Error("Select a Compose file first.");
  const consumers = parseCertificateConsumers(input);
  const resolved = await resolveComposeConfigDetailed(projectRepoDir(project), project.composeFile, expectedComposeProjectName(project));
  if (!resolved.ok) throw new Error(`Cannot resolve Compose for managed certificate delivery. ${resolved.reason}`);
  if (actionRegistry.get(projectRepoKey(project.id))?.status === "running") throw new Error("Wait for the active deployment operation to finish.");
  const existing = listProjectCertificates(project.id).filter((binding) => !binding.removing && binding.id !== except);
  validateCertificateMounts(resolved.doc, [...existing.flatMap(certificateConsumers), ...consumers]);
  return consumers;
}

function view(binding: ReturnType<typeof listProjectCertificates>[number], mounted: boolean | null) {
  return {
    id: binding.id, hostname: binding.hostname, consumers: certificateConsumers(binding),
    issued: !!binding.issued_fingerprint,
    published: !binding.removing && binding.published_revision === binding.revision && !!binding.fingerprint && binding.fingerprint === binding.issued_fingerprint && !binding.delivery_error,
    mounted,
    removing: !!binding.removing, expiresAt: binding.expires_at, fingerprint: binding.fingerprint,
    issueError: binding.issue_error, deliveryError: binding.delivery_error,
  };
}

router.get("/:id/certificates", requireAuth, async (req, res) => {
  const project = projectFor(req, res);
  if (!project) return;
  const bindings = listProjectCertificates(project.id);
  const mounts = bindings.length ? await runningCertificateMounts(expectedComposeProjectName(project)).catch(() => null) : null;
  res.json(bindings.map((binding) => view(binding, mounts ? bindingMounted(binding, mounts) : null)));
});

router.get("/:id/certificate-suggestions", requireAuth, (req, res) => {
  const project = projectFor(req, res);
  if (project) res.json(certificateRestoreSuggestions(project.id));
});

router.delete("/:id/certificate-suggestions/:hostname", requireAuth, (req, res) => {
  const project = projectFor(req, res);
  if (!project) return;
  const { hostname } = req.params;
  if (typeof hostname !== "string" || !certificateRestoreSuggestions(project.id).some((entry) => entry.hostname === hostname)) {
    res.status(404).json({ error: "Certificate restore suggestion not found." }); return;
  }
  dismissCertificateSuggestion(project.id, hostname);
  auditLog(req.user ?? "unknown", "project.certificate-suggestion-dismiss", hostname, "ok", { projectId: project.id });
  res.json({ ok: true });
});

router.post("/:id/certificates", requireAuth, async (req, res) => {
  const project = projectFor(req, res);
  if (!project) return;
  try {
    const consumers = await validatedConsumers(project, req.body?.consumers);
    const binding = createProjectCertificate(project.id, req.body?.hostname, consumers);
    auditLog(req.user ?? "unknown", "project.certificate-create", binding.hostname, "ok", { projectId: project.id });
    background(reconcileProjectCertificate(binding.id, true), project.id);
    res.status(202).json(view(binding, false));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.patch("/:id/certificates/:certificateId", requireAuth, async (req, res) => {
  const project = projectFor(req, res);
  if (!project) return;
  const binding = bindingFor(req, res, project.id);
  if (!binding) return;
  if (binding.removing) { res.status(409).json({ error: "Certificate removal is pending." }); return; }
  try {
    const consumers = await validatedConsumers(project, req.body?.consumers, binding.id);
    updateCertificateConsumers(binding, consumers);
    auditLog(req.user ?? "unknown", "project.certificate-consumers", binding.hostname, "ok", { projectId: project.id, consumers });
    background(reconcileProjectCertificate(binding.id), project.id);
    res.status(202).json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.post("/:id/certificates/:certificateId/retry", requireAuth, (req, res) => {
  const project = projectFor(req, res);
  if (!project) return;
  const binding = bindingFor(req, res, project.id);
  if (!binding) return;
  background(binding.removing
    ? cleanupProjectCertificates(project.id)
    : reconcileProjectCertificate(binding.id, true), project.id);
  res.status(202).json({ ok: true });
});

router.delete("/:id/certificates/:certificateId", requireAuth, (req, res) => {
  const project = projectFor(req, res);
  if (!project) return;
  const binding = bindingFor(req, res, project.id);
  if (!binding) return;
  if (actionRegistry.get(projectRepoKey(project.id))?.status === "running") {
    res.status(409).json({ error: "Wait for the active deployment operation to finish." }); return;
  }
  markCertificateRemoving(binding);
  auditLog(req.user ?? "unknown", "project.certificate-remove", binding.hostname, "ok", { projectId: project.id });
  background(cleanupProjectCertificates(project.id), project.id);
  res.status(202).json({ ok: true });
});

export default router;
