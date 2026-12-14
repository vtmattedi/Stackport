import { announceBranchPreview } from "../github/branchPreview";
import { ensureProjectProxyNetwork } from "../deployments/operations";
import { projectCertificateDeps, provisionProjectDomainTls } from "./certificates/project";
import { renameProjectHostname, type RenameDeps } from "./managedDomains";
import { actionRegistry, projectRepoKey, projectSslKey } from "../actions/registry";
import { getProjectDomain, getProjectDomainRawNginx, parseDomainMaxRequestBodyBytes, parseDomainRawNginx, setProjectDomainHttpIngress, setProjectDomainRawNginx, type DomainRawNginx, type ProjectDomain } from "./domains";
import { auditLog } from "../../shared/logger";
import { applyDomainIngressMutation, hasUsableCertificate } from "./nginx/configWriter";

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

/** Domain policies do not provision TLS or change network attachments. */
function startIngressChange(domain: ProjectDomain, kind: string, actor: string, change: () => () => void): ReturnType<typeof actionRegistry.tryStart> {
  const { projectId, id: domainId } = domain;
  if (actionRegistry.get(projectSslKey(projectId, domainId))?.status === "running") return null;
  return actionRegistry.tryStart(projectRepoKey(projectId), kind, { projectId, domainId, domain: domain.domain }, async () => {
    try {
      const result = await applyDomainIngressMutation(() => {
        const current = getProjectDomain(projectId, domainId);
        if (!current || current.domain !== domain.domain || current.service !== domain.service || current.containerPort !== domain.containerPort ||
            current.useSsl !== domain.useSsl || current.maxRequestBodyBytes !== domain.maxRequestBodyBytes ||
            actionRegistry.get(projectSslKey(projectId, domainId))?.status === "running") throw new Error("Domain changed or is busy.");
        return { rollback: change(), routed: !!current.service && !!current.containerPort };
      });
      auditLog(actor, `project.${kind}`, domain.domain, result.ok ? "ok" : "fail");
      return result;
    } catch {
      auditLog(actor, `project.${kind}`, domain.domain, "fail");
      return { ok: false, output: "Domain policy could not be saved; review the domain and try again." };
    }
  });
}

export function startProjectDomainHttpIngress(projectId: number, domainId: number, value: unknown, actor: string): ReturnType<typeof actionRegistry.tryStart> {
  const maxRequestBodyBytes = parseDomainMaxRequestBodyBytes(value);
  const domain = getProjectDomain(projectId, domainId);
  if (!domain) return null;
  return startIngressChange(domain, "domain-http-ingress", actor, () => {
    if (!setProjectDomainHttpIngress(projectId, domainId, maxRequestBodyBytes)) throw new Error("Domain not found.");
    return () => { setProjectDomainHttpIngress(projectId, domainId, domain.maxRequestBodyBytes); };
  });
}

export function startProjectDomainRawNginx(projectId: number, domainId: number, input: DomainRawNginx, actor: string): ReturnType<typeof actionRegistry.tryStart> {
  const value = parseDomainRawNginx(input.extraConfig, input.extraBlocks);
  const domain = getProjectDomain(projectId, domainId);
  const previous = getProjectDomainRawNginx(projectId, domainId);
  if (!domain || !previous) return null;
  return startIngressChange(domain, "domain-raw-nginx", actor, () => {
    if (!setProjectDomainRawNginx(projectId, domainId, value)) throw new Error("Domain not found.");
    return () => { setProjectDomainRawNginx(projectId, domainId, previous); };
  });
}
