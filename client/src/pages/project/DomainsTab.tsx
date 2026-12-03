import { useEffect, useState } from "react";
import { AlertTriangle, Globe, Loader, Plus } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { ActionRecord, ManagedDomain, Project, ProjectDomain, ProxyProtocol, TcpExposure } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { ExpandableCard } from "../../components/ExpandableCard";
import { AppSelect } from "../../components/AppSelect";
import { NumberInput } from "../../components/NumberInput";
import { ProjectIngressSelect } from "../../components/ProjectIngressSelect";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { CheckRow } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group";
import { Stack } from "../../components/ui/stack";
import { Switch } from "../../components/ui/switch";
import { waitForActionResult } from "../../context/ActionTracker";
import { Hint } from "../../components/ui/text";
import { jsonEqual, useSystemActions, useSystemSelector } from "../../context/SystemContext";
import { notify } from "../../lib/notify";
import styles from "../ProjectDetails.module.scss";
import { DomainRow, TcpExposureRow } from "./IngressRows";
import { useProjectTcpExposures } from "./useProjectData";
import { ProjectCertificates } from "./ProjectCertificates";

const proxyOptions = [
  { value: "off", label: "Plain TCP" },
  { value: "v1", label: "PROXY v1" },
  { value: "v2", label: "PROXY v2" },
];

type Updater<T> = T | ((current: T) => T);

/** Domains (routed through nginx, with SSL) and public TCP ports. Changes apply
 *  immediately; nothing here goes through the Settings form. */
export function DomainsTab({ project, setProject, domains, setDomains }: {
  project: Project;
  setProject: (next: Updater<Project | null>) => void;
  domains: ProjectDomain[];
  setDomains: (next: Updater<ProjectDomain[]>) => void;
}) {
  const confirm = useConfirm();
  const { certbotAction, issueProjectDomainSsl, refreshSystem } = useSystemActions();
  const [tcpExposures, setTcpExposures] = useProjectTcpExposures(project.id, true);
  const [newDomainInput, setNewDomainInput] = useState("");
  // Base domains the admin manages (Settings > Domains): a new hostname is a label on one of them. With none, or when
  // "other hostname" is chosen, the full hostname is typed as before.
  const [managed, setManaged] = useState<ManagedDomain[]>([]);
  const [baseId, setBaseId] = useState<number | null>(null);
  const [label, setLabel] = useState("");
  const [canonical, setCanonical] = useState<"apex" | "www">("apex");
  const [typeFull, setTypeFull] = useState(false);
  const [allowHttp, setAllowHttp] = useState(false);
  const [renameAllowHttp, setRenameAllowHttp] = useState(false);
  const [renaming, setRenaming] = useState<ProjectDomain | null>(null);
  const [renameLabel, setRenameLabel] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameResult, setRenameResult] = useState<{ ok: boolean; steps: string[]; reason?: string } | null>(null);
  useEffect(() => {
    let live = true;
    api.getManagedDomains().then(({ domains: list }) => { if (live) { setManaged(list); setBaseId((current) => current ?? list.find((d) => d.isDefault)?.id ?? list[0]?.id ?? null); } }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  const useManaged = managed.length > 0 && !typeFull && baseId !== null;
  const chosenBase = managed.find((d) => d.id === baseId) ?? null;
  const baseOptions = managed.map((d) => ({ value: String(d.id), label: `.${d.name}` }));
  const bareDomain = label.trim() === "@";
  const previewHostname = !chosenBase || !label.trim() ? "" : bareDomain ? (canonical === "www" ? `www.${chosenBase.name}` : chosenBase.name) : `${label.trim().toLowerCase()}.${chosenBase.name}`;
  const [newDomainService, setNewDomainService] = useState("");
  const [newDomainPort, setNewDomainPort] = useState("");
  const [addingDomain, setAddingDomain] = useState(false);
  const [domainError, setDomainError] = useState("");
  const [newTcpPublicPort, setNewTcpPublicPort] = useState("");
  const [newTcpService, setNewTcpService] = useState("");
  const [newTcpContainerPort, setNewTcpContainerPort] = useState("");
  const [proxyProtocol, setProxyProtocol] = useState<ProxyProtocol>("off");
  const [editingTcp, setEditingTcp] = useState<TcpExposure | null>(null);
  const [addingTcpExposure, setAddingTcpExposure] = useState(false);
  const [tcpExposureError, setTcpExposureError] = useState("");
  const domainNames = domains.map((d) => d.domain);
  const certbotInfo = useSystemSelector((snap) => {
    const certbot = snap.system?.certbot;
    return {
      available: !!(certbot?.available && certbot?.emailConfigured),
      entries: (certbot?.entries ?? []).filter((entry) => domainNames.includes(entry.domain)),
    };
  }, jsonEqual);
  const certbotRecords = useSystemSelector(
    (snap) => snap.systemActions.certbot.filter((entry) => domainNames.includes(entry.meta?.["domain"] as string)),
    jsonEqual,
  );

  async function handleCertAction(domain: string, action: "issue" | "renew" | "delete") {
    await certbotAction(domain, action);
  }

  async function addDomain() {
    const port = Number(newDomainPort);
    const hostnameReady = useManaged ? label.trim() !== "" : newDomainInput.trim() !== "";
    if (!project || !hostnameReady || !newDomainService.trim() || !Number.isInteger(port) || port <= 0) return;
    setAddingDomain(true);
    setDomainError("");
    try {
      const created = useManaged && baseId !== null
        ? await api.addManagedProjectDomain(project.id, { managedDomainId: baseId, label: label.trim(), canonical: bareDomain ? canonical : undefined, service: newDomainService.trim(), containerPort: port, allowHttp })
        : await api.addProjectDomain(project.id, newDomainInput.trim(), newDomainService.trim(), port, allowHttp);
      setDomains((current) => [...current, created]);
      if (project.healthCheckDomainId === null) {
        setProject((current) => current ? { ...current, healthCheckDomainId: created.id } : current);
      }
      setNewDomainInput("");
      setLabel("");
      setNewDomainService("");
      setNewDomainPort("");
      setAllowHttp(false);
      if (created.sslActionId) {
        void waitForActionResult(created.sslActionId).then((final) => {
          if (!final.ok) setDomainError(final.log || "Certificate issuance failed.");
          refreshSystem();
        }).catch((err: unknown) => notify.error(err, "Could not track certificate issuance"));
      }
    } catch (err) {
      setDomainError(err instanceof ApiError ? err.message : "Failed to add domain");
    } finally {
      setAddingDomain(false);
    }
  }

  async function renameDomain() {
    if (!project || !renaming || !renameLabel.trim()) return;
    const managedRename = renaming.managedDomainId !== null && baseId !== null;
    const ok = await confirm({
      title: `Rename ${renaming.domain}?`,
      description: renameAllowHttp ? "The old hostname is removed once the new HTTP route is ready." : "The old hostname stays active while Stackport prepares HTTPS for the new address.",
      confirmLabel: "Rename",
      destructive: true,
    });
    if (!ok) return;
    setRenameBusy(true);
    setRenameResult(null);
    try {
      const started = await api.renameProjectHostname(project.id, renaming.id, {
        ...(managedRename ? { managedDomainId: baseId, label: renameLabel.trim(), canonical: renameLabel.trim() === "@" ? canonical : undefined } : { domain: renameLabel.trim() }),
        allowHttp: renameAllowHttp,
      });
      const result = started.action ? await waitForActionResult(started.action.id) : null;
      setRenameResult({ ok: !!result?.ok, steps: result?.log.split("\n").filter(Boolean) ?? [], reason: result?.ok ? undefined : "The hostname could not be changed." });
      refreshSystem();
      if (result?.ok) {
        setDomains(await api.listProjectDomains(project.id));
        setRenaming(null);
        setRenameLabel("");
        notify.success("Hostname renamed.");
      }
    } catch (err) {
      notify.error(err, "Could not rename the hostname");
    } finally {
      setRenameBusy(false);
    }
  }

  async function addTcpExposure() {
    const publicPort = Number(newTcpPublicPort);
    const containerPort = Number(newTcpContainerPort);
    if (!project || !Number.isInteger(publicPort) || !newTcpService || !Number.isInteger(containerPort)) return;
    setAddingTcpExposure(true);
    setTcpExposureError("");
    try {
      const created = editingTcp
        ? await api.updateTcpExposure(project.id, editingTcp.id, newTcpService, containerPort, proxyProtocol)
        : await api.addTcpExposure(project.id, publicPort, newTcpService, containerPort, proxyProtocol);
      setTcpExposures((current) => [...current.filter((item) => item.id !== created.id), created].sort((a, b) => a.publicPort - b.publicPort));
      setEditingTcp(null);
      setProxyProtocol("off");
      setNewTcpPublicPort("");
      setNewTcpService("");
      setNewTcpContainerPort("");
      notify.success(`TCP port ${publicPort} is exposed.`);
    } catch (err) {
      setTcpExposureError(err instanceof ApiError ? err.message : "Failed to add TCP exposure");
    } finally {
      setAddingTcpExposure(false);
    }
  }

  async function removeTcpExposureRow(exposure: TcpExposure) {
    if (!project) return;
    const ok = await confirm({
      title: `Remove public TCP port ${exposure.publicPort}?`,
      description: `This removes only the StackPort TCP proxy to ${exposure.service}:${exposure.containerPort}.`,
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.removeTcpExposure(project.id, exposure.id);
      setTcpExposures((current) => current.filter((item) => item.id !== exposure.id));
      notify.success(`TCP port ${exposure.publicPort} removed.`);
    } catch (err) {
      notify.error(err, `Failed to remove TCP port ${exposure.publicPort}`);
    }
  }

  async function routeReservedDomain(domain: ProjectDomain, target: string) {
    if (!target) return;
    const [service, port] = target.split(":");
    setDomainError("");
    try {
      const updated = await api.setProjectDomainRoute(project.id, domain.id, service, Number(port));
      setDomains((current) => current.map((item) => item.id === updated.id ? updated : item));
      if (updated.sslActionId) {
        const final = await waitForActionResult(updated.sslActionId);
        if (!final.ok) setDomainError(final.log || "Certificate issuance failed.");
        refreshSystem();
      }
    } catch (err) {
      setDomainError(err instanceof Error ? err.message : "Could not set the route.");
    }
  }

  async function removeDomainRow(domain: ProjectDomain) {
    if (!project) return;
    const ok = await confirm({
      title: `Remove ${domain.domain}?`,
      description: "This stops routing the domain to this project. Any issued certificate stays on disk untouched.",
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.removeProjectDomain(project.id, domain.id);
      const remainingDomains = domains.filter((d) => d.id !== domain.id);
      const nextDomainId = project.healthCheckDomainId === domain.id ? remainingDomains[0]?.id ?? null : project.healthCheckDomainId;
      setDomains(remainingDomains);
      setProject((current) => current ? { ...current, healthCheckDomainId: nextDomainId } : current);
    } catch (err) {
      notify.error(err, `Failed to remove ${domain.domain}`);
    }
  }

  async function toggleDomainSsl(domain: ProjectDomain, useSsl: boolean) {
    if (!project) return;
    try {
      const updated = await api.setProjectDomainSsl(project.id, domain.id, useSsl);
      setDomains((current) => current.map((d) => (d.id === domain.id ? updated : d)));
    } catch (err) {
      notify.error(err, `Failed to update SSL for ${domain.domain}`);
    }
  }

  async function issueDomainSsl(domain: ProjectDomain) {
    if (!project) return;
    const final = await issueProjectDomainSsl(project.id, domain.id);
    if (final?.ok) {
      setDomains((current) => current.map((d) => (d.id === domain.id ? { ...d, useSsl: true } : d)));
    }
  }


  function certbotRecordFor(domain: string): ActionRecord | null {
    return certbotRecords
      .filter((entry) => entry.meta?.["domain"] === domain)
      .reduce<ActionRecord | null>((latest, entry) => (
        !latest || new Date(entry.startedAt) > new Date(latest.startedAt) ? entry : latest
      ), null);
  }

  const certbotAvailable = certbotInfo.available;
  function certbotEntryFor(domain: string) {
    return certbotInfo.entries.find((e) => e.domain === domain) ?? null;
  }

  return (
    <>
      {/* ── Domains & ports card (changes apply immediately, not through Save) ── */}
      <ExpandableCard
        icon={<Globe size={13} />}
        title="Domains & ports"
        storageKey="project.ingress"
        defaultOpen
        summary={<span className={styles.cardSummaryText}>{domains.length} domain{domains.length === 1 ? "" : "s"}{tcpExposures.length > 0 ? ` · ${tcpExposures.length} TCP` : ""}</span>}
      >
        <div className={styles.ingressBlock}>
          <div className={styles.historyHeading}>Domains</div>
          <p className="muted-text">Each domain routes to a compose service and container port over the shared ingress network.</p>
          <div className="row-actions">
            {useManaged ? (
              <>
                <Input
                  type="text"
                  placeholder="label, or @ for the bare domain"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  className={styles.domainInput}
                  aria-label="Hostname label"
                />
                <AppSelect value={baseId === null ? "" : String(baseId)} onValueChange={(value) => setBaseId(Number(value))} options={baseOptions} placeholder="Base domain" triggerClassName="w-[180px]! flex-none!" />
              </>
            ) : (
              <Input
                type="text"
                placeholder="myapp.example.com"
                value={newDomainInput}
                onChange={(e) => setNewDomainInput(e.target.value)}
                className={styles.domainInput}
              />
            )}
            <ProjectIngressSelect projectId={project.id} composeFile={project.composeFile}
              refreshKey={project.updatedAt} disabled={addingDomain}
              value={newDomainService && newDomainPort ? `${newDomainService}:${newDomainPort}` : ""}
              onValueChange={value => { const [service = "", port = ""] = value.split(":"); setNewDomainService(service); setNewDomainPort(port); }} />
            <Button
              type="button"
              variant="outline"
              size="default"
              onClick={() => void addDomain()}
              disabled={addingDomain || (useManaged ? !label.trim() : !newDomainInput.trim()) || !newDomainService.trim() || !newDomainPort.trim()}
              title={(useManaged ? !label.trim() : !newDomainInput.trim()) ? "Type a domain first" : !newDomainService.trim() ? "Pick the service and port it should reach" : undefined}
            >
              {addingDomain ? <Loader size={12} className="spin" /> : <Plus size={12} />}
              Add domain
            </Button>
          </div>
          <CheckRow control={<Switch checked={allowHttp} onCheckedChange={setAllowHttp} disabled={addingDomain} />} title="Allow non-secure HTTP" hint="By default, Stackport issues a certificate and redirects HTTP to HTTPS." />
          {managed.length > 0 && (
            <Stack gap={2}>
              {previewHostname && <Hint>Hostname: <code className="mono">{previewHostname}</code></Hint>}
              {useManaged && bareDomain && chosenBase && (
                <RadioGroup value={canonical} onValueChange={(value) => setCanonical(value as "apex" | "www")} aria-label="Canonical name">
                  <CheckRow control={<RadioGroupItem value="apex" />} title={chosenBase.name} hint="www redirects to it" />
                  <CheckRow control={<RadioGroupItem value="www" />} title={`www.${chosenBase.name}`} hint={`${chosenBase.name} redirects to it`} />
                </RadioGroup>
              )}
              <CheckRow control={<Checkbox checked={typeFull} onCheckedChange={(checked) => setTypeFull(checked === true)} />} title="Type the whole hostname" hint="For a hostname that is not under one of your base domains." />
            </Stack>
          )}
          {renaming && (
            <div className="row-actions">
              <span className="muted-text">Rename <code className="mono">{renaming.domain}</code> to</span>
              <Input type="text" placeholder={renaming.managedDomainId === null ? "new.example.com" : "label, or @"} value={renameLabel} onChange={(e) => setRenameLabel(e.target.value)} className={styles.domainInput} aria-label="New label" />
              {renaming.managedDomainId !== null && <AppSelect value={baseId === null ? "" : String(baseId)} onValueChange={(value) => setBaseId(Number(value))} options={baseOptions} placeholder="Base domain" triggerClassName="w-[180px]! flex-none!" />}
              <CheckRow control={<Switch checked={renameAllowHttp} onCheckedChange={setRenameAllowHttp} disabled={renameBusy} />} title="Allow non-secure HTTP" />
              <Button type="button" size="default" disabled={renameBusy || !renameLabel.trim()} onClick={() => void renameDomain()}>
                {renameBusy ? <Loader size={12} className="spin" /> : null} Rename
              </Button>
              <Button type="button" variant="outline" size="default" disabled={renameBusy} onClick={() => { setRenaming(null); setRenameResult(null); }}>Cancel</Button>
            </div>
          )}
          {renameResult && (
            <div role="status" className="muted-text">
              {renameResult.reason && <strong>{renameResult.reason}</strong>}
              <ul>{renameResult.steps.map((step, i) => <li key={i}>{step}</li>)}</ul>
            </div>
          )}
          {domainError && <div className={styles.inlineError}>{domainError}</div>}
          {domains.length === 0 ? (
            <div className="muted-text">No domains routed to this project.</div>
          ) : (
            <div className={styles.ingressList}>
              {domains.map((domain) => (
                <div key={domain.id}>
                <DomainRow
                  domain={domain}
                  cert={certbotEntryFor(domain.domain)}
                  certRecord={certbotRecordFor(domain.domain)}
                  certbotAvailable={certbotAvailable}
                  onToggleSsl={(checked) => void toggleDomainSsl(domain, checked)}
                  onIssue={() => void issueDomainSsl(domain)}
                  onCertAction={(action) => void handleCertAction(domain.domain, action)}
                  onRemove={() => void removeDomainRow(domain)}
                  onRename={() => { setRenaming(domain); setRenameLabel(""); setRenameAllowHttp(false); setRenameResult(null); }}
                />
                {!domain.service && <ProjectIngressSelect projectId={project.id} composeFile={project.composeFile}
                  refreshKey={project.updatedAt} value="" onValueChange={(value) => void routeReservedDomain(domain, value)} />}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className={styles.ingressBlock}>
          <div className={styles.historyHeading}>TCP ports</div>
          <div className={styles.tcpWarningCard} role="note" aria-label="Public TCP security warning">
            <AlertTriangle size={17} />
            <div>
              <strong>Public TCP security boundary</strong>
              <span>Public TCP ports are reachable outside the VPS. Authentication, TLS, and protocol security remain the application's responsibility.</span>
            </div>
          </div>
          <div className="row-actions">
            <NumberInput
              min={1}
              max={65535}
              placeholder="Public port"
              aria-label="Public port"
              disabled={!!editingTcp}
              value={newTcpPublicPort === "" ? null : Number(newTcpPublicPort)}
              onValueChange={(port) => setNewTcpPublicPort(port == null ? "" : String(port))}
              className={styles.portInput}
            />
            <ProjectIngressSelect projectId={project.id} composeFile={project.composeFile}
              refreshKey={project.updatedAt} disabled={addingTcpExposure}
              value={newTcpService && newTcpContainerPort ? `${newTcpService}:${newTcpContainerPort}` : ""}
              onValueChange={value => { const [service = "", port = ""] = value.split(":"); setNewTcpService(service); setNewTcpContainerPort(port); }} />
            <AppSelect options={proxyOptions} value={proxyProtocol} onValueChange={(value) => setProxyProtocol(value as ProxyProtocol)} />
            <Button type="button" variant="outline" size="default" onClick={() => void addTcpExposure()}
              disabled={addingTcpExposure || !newTcpPublicPort || !newTcpService || !newTcpContainerPort}
              title={!newTcpPublicPort ? "Type a public port first" : !newTcpService ? "Pick the service and port it should reach" : undefined}>
              {addingTcpExposure ? <Loader size={12} className="spin" /> : <Plus size={12} />}
              {editingTcp ? "Save changes" : "Expose"}
            </Button>
            {editingTcp && <Button type="button" variant="ghost" onClick={() => { setEditingTcp(null); setProxyProtocol("off"); }}>Cancel</Button>}
          </div>
          {proxyProtocol !== "off" && <Hint>Use isolated ingress and a matching backend listener restricted to the assigned proxy address. Changing modes can interrupt active connections.</Hint>}
          {tcpExposureError && <div className={styles.inlineError}>{tcpExposureError}</div>}
          {tcpExposures.length === 0 ? (
            <div className="muted-text">No public TCP ports configured.</div>
          ) : (
            <div className={styles.ingressList}>
              {tcpExposures.map((exposure) => (
                <TcpExposureRow key={exposure.id} exposure={exposure} onRemove={() => void removeTcpExposureRow(exposure)} onRetry={() => {
                  void api.retryTcpExposure(project.id, exposure.id).then(() => api.listTcpExposures(project.id)).then(setTcpExposures)
                    .catch((error: Error) => setTcpExposureError(error.message));
                }} onEdit={() => {
                  setEditingTcp(exposure);
                  setNewTcpPublicPort(String(exposure.publicPort));
                  setNewTcpService(exposure.service);
                  setNewTcpContainerPort(String(exposure.containerPort));
                  setProxyProtocol(exposure.proxyProtocol ?? "off");
                }} />
              ))}
            </div>
          )}
        </div>
      </ExpandableCard>

      <ProjectCertificates projectId={project.id} />
    </>
  );
}
