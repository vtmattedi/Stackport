import { announceBranchPreview } from "../github/branchPreview";
import { ensureProjectProxyNetwork } from "../deployments/operations";
import { projectCertificateDeps, provisionProjectDomainTls } from "./certificates/project";
import { renameProjectHostname, type RenameDeps } from "./managedDomains";
import { actionRegistry, projectRepoKey, projectSslKey } from "../actions/registry";
import { getProjectDomain, parseDomainMaxRequestBodyBytes, setProjectDomainHttpIngress, type ProjectDomain } from "./domains";
import { auditLog } from "../../shared/logger";
import { hasUsableCertificate } from "./nginx/configWriter";

/** The real dependencies of a hostname change: nginx applied from the current rows, with certificate issuance for HTTPS.
 *  Shared by the HTTP route and the MCP tool so the two cannot drift. */
export function realRenameDeps(projectId: number): RenameDeps {
  return projectCertificateDeps(() => ensureProjectProxyNetwork(projectId));
}

export { renameProjectHostname };

export function startProjectDomainTls(domain: ProjectDomain, actor: string): ReturnType<typeof actionRegistry.tryStart> {
  const { projectId, id: domainId } = domain;
  return actionRegistry.tryStart(projectSslKey(projectId, domainId), "ssl-issue", { projectId, domainId, domain: domain.domain }, () => issueTls(domain, actor));
}

async function issueTls(domain: ProjectDomain, actor: string): Promise<{ ok: boolean; output: string }> {
  const result = await provisionProjectDomainTls(domain, realRenameDeps(domain.projectId));
  auditLog(actor, "project.ssl-issue", domain.domain, result.ok ? "ok" : "fail");
  const preview = result.ok ? await announceBranchPreview(domain.projectId) : "";
  return { ...result, output: [result.output, preview].filter(Boolean).join("\n") };
}

export function startProjectDomainRoute(domain: ProjectDomain, actor: string): ReturnType<typeof actionRegistry.tryStart> {
  const { projectId, id: domainId } = domain;
  return actionRegistry.tryStart(projectRepoKey(projectId), "domain-route", { projectId, domainId, domain: domain.domain }, async () => {
    if (domain.useSsl && !await hasUsableCertificate(domain.domain)) return issueTls(domain, actor);
    const applied = await realRenameDeps(projectId).applyNginx();
    const preview = applied.ok ? await announceBranchPreview(projectId) : "";
    return { ok: applied.ok, output: [applied.message, preview].filter(Boolean).join("\n") };
  });
}

/** A policy update does not issue certificates or change a route. Reserve the project
 * action before persisting, then apply the generated proxy config and report its result. */
export function startProjectDomainHttpIngress(projectId: number, domainId: number, value: unknown, actor: string): ReturnType<typeof actionRegistry.tryStart> {
  const maxRequestBodyBytes = parseDomainMaxRequestBodyBytes(value);
  const domain = getProjectDomain(projectId, domainId);
  if (!domain || actionRegistry.get(projectSslKey(projectId, domainId))?.status === "running") return null;
  return actionRegistry.tryStart(projectRepoKey(projectId), "domain-http-ingress", { projectId, domainId, domain: domain.domain }, async () => {
    if (!setProjectDomainHttpIngress(projectId, domainId, maxRequestBodyBytes)) return { ok: false, output: "Domain not found." };
    try {
      const applied = await realRenameDeps(projectId).applyNginx();
      if (!applied.ok) setProjectDomainHttpIngress(projectId, domainId, domain.maxRequestBodyBytes);
      auditLog(actor, "project.domain-http-ingress", domain.domain, applied.ok ? "ok" : "fail", { maxRequestBodyBytes });
      return { ok: applied.ok, output: applied.message };
    } catch (err) {
      setProjectDomainHttpIngress(projectId, domainId, domain.maxRequestBodyBytes);
      auditLog(actor, "project.domain-http-ingress", domain.domain, "fail", { maxRequestBodyBytes });
      throw err;
    }
  });
}
