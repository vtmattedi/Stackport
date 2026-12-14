import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe, Loader, Plus, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { ActionRecord, ManagedDomain, Project, ProjectDomain } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { useConfirm } from "../../components/ConfirmDialog";
import { ProjectIngressSelect } from "../../components/ProjectIngressSelect";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { CheckRow, Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Textarea } from "../../components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group";
import { Stack } from "../../components/ui/stack";
import { Switch } from "../../components/ui/switch";
import { Hint, Prose } from "../../components/ui/text";
import { waitForActionResult } from "../../context/ActionTracker";
import { jsonEqual, useSystemActions, useSystemSelector } from "../../context/SystemContext";
import { DomainRow } from "./IngressRows";
import { ProjectCertificates } from "./ProjectCertificates";

const FAILURE_LABEL: Record<string, string> = {
  "name-does-not-resolve": "Service name does not resolve",
  "connection-refused": "Service refused the connection",
  "timed-out": "Service did not answer",
  "probe-failed": "Service could not be checked",
};

type Updater<T> = T | ((current: T) => T);
type HostnameDraft = { value: string; baseId: number | null; canonical: "apex" | "www"; allowHttp: boolean };
const blankDraft: HostnameDraft = { value: "", baseId: null, canonical: "apex", allowHttp: false };

function HostnameFields({ id, draft, setDraft, bases, disabled }: {
  id: string; draft: HostnameDraft; setDraft: (next: HostnameDraft) => void; bases: ManagedDomain[]; disabled: boolean;
}) {
  const base = bases.find(({ id }) => id === draft.baseId);
  const label = draft.value.trim().toLowerCase();
  const apex = base && label === "@";

  return <>
    {bases.length > 0 && (
      <Field label="Base domain" htmlFor={id + "-base"}>
        <AppSelect id={id + "-base"} value={base ? String(base.id) : ""} disabled={disabled}
          onValueChange={(value) => setDraft({ ...draft, baseId: value ? Number(value) : null })}
          options={[{ value: "", label: "Enter a full hostname" }, ...bases.map(({ id, name }) => ({ value: String(id), label: name }))]} />
      </Field>
    )}
    <Field label={base ? "Hostname label" : "Hostname"} htmlFor={id + "-name"}
      hint={base ? "Use @ for the base domain itself." : "Make its DNS record point to this VPS."}>
      <Input id={id + "-name"} value={draft.value} disabled={disabled} required placeholder={base ? "app" : "app.example.com"}
        onChange={(event) => setDraft({ ...draft, value: event.target.value })} />
    </Field>
    {base && label && <Hint className="col-span-full">
      Hostname <span className="mono wrap-anywhere">{apex ? (draft.canonical === "www" ? "www." : "") + base.name : label + "." + base.name}</span>
    </Hint>}
    {apex && <RadioGroup className="col-span-full" value={draft.canonical} disabled={disabled}
      onValueChange={(value) => setDraft({ ...draft, canonical: value === "www" ? "www" : "apex" })} aria-label="Canonical hostname">
      <CheckRow control={<RadioGroupItem value="apex" />} title={base.name} hint="Redirect www to the base domain." />
      <CheckRow control={<RadioGroupItem value="www" />} title={`www.${base.name}`} hint="Redirect the base domain to www." />
    </RadioGroup>}
    <CheckRow className="col-span-full" title="Allow plain HTTP" hint="With HTTPS required, Stackport requests a certificate before serving HTTPS."
      control={<Switch checked={draft.allowHttp} disabled={disabled} onCheckedChange={(allowHttp) => setDraft({ ...draft, allowHttp })} />} />
  </>;
}

export function DomainsTab({ project, setProject, domains, setDomains }: {
  project: Project;
  setProject: (next: Updater<Project | null>) => void;
  domains: ProjectDomain[];
  setDomains: (next: Updater<ProjectDomain[]>) => void;
}) {
  const confirm = useConfirm();
  const queries = useQueryClient();
  const { certbotAction, issueProjectDomainSsl, refreshSystem } = useSystemActions();
  const [draft, setDraft] = useState<HostnameDraft>(blankDraft);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [certErrors, setCertErrors] = useState<Record<number, string>>({});
  const [rename, setRename] = useState<{ host: ProjectDomain; draft: HostnameDraft } | null>(null);
  const [route, setRoute] = useState<{ host: ProjectDomain; target: string } | null>(null);
  const [httpIngress, setHttpIngress] = useState<{ host: ProjectDomain; size: string } | null>(null);
  const [rawIngress, setRawIngress] = useState<{ host: ProjectDomain; extraConfig: string; extraBlocks: string } | null>(null);
  const managed = useQuery({ queryKey: ["managed-domains"], queryFn: api.getManagedDomains });
  const bases = managed.data?.domains ?? [];
  const healthKey = ["project", project.id, "ingress-health"];
  const hasRoutes = domains.some((host) => host.service && host.containerPort);
  const health = useQuery({ queryKey: healthKey, queryFn: () => api.getProjectIngressHealth(project.id), enabled: hasRoutes, retry: false });

  useEffect(() => {
    const defaults = managed.data?.domains;
    if (defaults?.length) setDraft((current) => ({
      ...current, baseId: current.baseId ?? defaults.find((base) => base.isDefault)?.id ?? defaults[0].id,
    }));
  }, [managed.data]);

  const names = domains.map((host) => host.domain);
  const certbot = useSystemSelector((snap) => ({
    available: !!snap.system?.certbot?.available && !!snap.system.certbot.emailConfigured,
    entries: (snap.system?.certbot?.entries ?? []).filter((entry) => names.includes(entry.domain)),
    actions: (snap.systemActions.certbot ?? []).filter((entry) => names.includes(String(entry.meta?.["domain"] ?? ""))),
  }), jsonEqual);

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try { await work(); }
    catch (error) { setError(error instanceof Error ? error.message : "Could not update the hostname."); }
    finally { setBusy(false); }
  }

  function updateHost(updated: ProjectDomain) {
    setDomains((current) => current.map((domain) => domain.id === updated.id ? updated : domain));
    void queries.invalidateQueries({ queryKey: healthKey });
  }

  async function trackCertificate(host: ProjectDomain, actionId: string) {
    setCertErrors((current) => ({ ...current, [host.id]: "" }));
    try {
      const final = await waitForActionResult(actionId);
      if (!final.ok) setCertErrors((current) => ({ ...current, [host.id]: final.log || "Certificate issuance failed." }));
    } catch (error) {
      setCertErrors((current) => ({ ...current, [host.id]: error instanceof Error ? error.message : "Could not check certificate issuance." }));
    } finally {
      refreshSystem();
    }
  }

  function addHostname() {
    if (!draft.value.trim() || !target) return;
    void run(async () => {
      const [service, port] = target.split(":");
      const value = draft.value.trim();
      const created = draft.baseId !== null
        ? await api.addManagedProjectDomain(project.id, { managedDomainId: draft.baseId, label: value, canonical: value === "@" ? draft.canonical : undefined, service, containerPort: Number(port), allowHttp: draft.allowHttp })
        : await api.addProjectDomain(project.id, value, service, Number(port), draft.allowHttp);
      setDomains((current) => [...current, created]);
      setProject((current) => current && current.healthCheckDomainId === null ? { ...current, healthCheckDomainId: created.id } : current);
      setDraft((current) => ({ ...current, value: "", canonical: "apex", allowHttp: false }));
      setTarget("");
      setMessage(`${created.domain} added.`);
      void queries.invalidateQueries({ queryKey: healthKey });
      if (created.sslActionId) void trackCertificate(created, created.sslActionId);
    });
  }

  function removeHostname(host: ProjectDomain) {
    void run(async () => {
      if (!(await confirm({
        title: `Remove ${host.domain}?`,
        description: "Stops traffic through this hostname. Its issued certificate stays on disk.",
        confirmLabel: "Remove", destructive: true,
      }))) return;
      await api.removeProjectDomain(project.id, host.id);
      const remaining = domains.filter(({ id }) => id !== host.id);
      setDomains((current) => current.filter(({ id }) => id !== host.id));
      setProject((current) => current?.healthCheckDomainId === host.id ? { ...current, healthCheckDomainId: remaining[0]?.id ?? null } : current);
      void queries.invalidateQueries({ queryKey: healthKey });
      setMessage(`${host.domain} removed.`);
    });
  }

  function renameHostname() {
    if (!rename || !rename.draft.value.trim()) return;
    const { host, draft } = rename;
    void run(async () => {
      if (!(await confirm({
        title: `Rename ${host.domain}?`,
        description: draft.allowHttp ? "The old route stays active until the new HTTP route is ready." : "The old route stays active while Stackport prepares HTTPS for the new hostname.",
        confirmLabel: "Rename", destructive: true,
      }))) return;
      const value = draft.value.trim();
      const started = await api.renameProjectHostname(project.id, host.id, {
        ...(draft.baseId === null ? { domain: value } : { managedDomainId: draft.baseId, label: value, canonical: value === "@" ? draft.canonical : undefined }),
        allowHttp: draft.allowHttp,
      });
      if (!started.started || !started.action) throw new Error(started.error ?? "Could not start the rename.");
      const result = await waitForActionResult(started.action.id);
      refreshSystem();
      if (!result.ok) {
        setCertErrors((current) => ({ ...current, [host.id]: result.log || "Could not prepare the new route." }));
        throw new Error("The hostname could not be renamed. Check the route and certificate output.");
      }
      setDomains(await api.listProjectDomains(project.id));
      void queries.invalidateQueries({ queryKey: healthKey });
      setRename(null);
      setMessage("Hostname renamed.");
    });
  }

  function openRawIngress(host: ProjectDomain) {
    void run(async () => {
      const raw = await api.getProjectDomainRawNginx(project.id, host.id);
      setRename(null); setRoute(null); setHttpIngress(null);
      setRawIngress({ host, extraConfig: raw.extraConfig ?? "", extraBlocks: raw.extraBlocks ?? "" });
    });
  }

  function saveRawIngress() {
    if (!rawIngress) return;
    const { host, extraConfig, extraBlocks } = rawIngress;
    void run(async () => {
      if (!(await confirm({ title: `Apply raw proxy configuration for ${host.domain}?`, description: "Raw directives run in the shared Nginx instance. Invalid configuration is rejected; only use trusted directives.", confirmLabel: "Apply", destructive: true }))) return;
      const started = await api.setProjectDomainRawNginx(project.id, host.id, { extraConfig: extraConfig.trim() || null, extraBlocks: extraBlocks.trim() || null });
      if (!started.started || !started.action) throw new Error(started.error ?? "Could not start the proxy change.");
      const final = await waitForActionResult(started.action.id);
      if (!final.ok) throw new Error(final.log || "Nginx could not apply the proxy configuration.");
      setRawIngress(null);
      setMessage(`Proxy configuration saved for ${host.domain}.`);
    });
  }

  function saveHttpIngress() {
    if (!httpIngress) return;
    const { host, size } = httpIngress;
    const bytes = size.trim() === "" ? null : Number(size) * 1024 * 1024;
    if (bytes !== null && (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > 1024 * 1024 * 1024)) {
      setError("Enter a body limit between 1 byte and 1024 MiB, or leave empty for the default."); return;
    }
    void run(async () => {
      const started = await api.setProjectDomainHttpIngress(project.id, host.id, bytes);
      if (!started.started || !started.action) throw new Error(started.error ?? "Could not start the ingress change.");
      const final = await waitForActionResult(started.action.id);
      setDomains(await api.listProjectDomains(project.id));
      if (!final.ok) throw new Error(final.log || "Nginx could not apply the ingress policy.");
      setHttpIngress(null);
      setMessage(`HTTP ingress saved for ${host.domain}.`);
    });
  }

  function saveRoute() {
    if (!route?.target) return;
    const { host, target } = route;
    void run(async () => {
      const [service, port] = target.split(":");
      if (host.service && host.containerPort && !(await confirm({
        title: `Change route for ${host.domain}?`,
        description: `Sends its traffic to ${service}:${port}.`,
        confirmLabel: "Save route",
      }))) return;
      const updated = await api.setProjectDomainRoute(project.id, host.id, service, Number(port));
      updateHost(updated);
      setRoute(null);
      setMessage(`Route saved for ${updated.domain}.`);
      if (updated.sslActionId) void trackCertificate(updated, updated.sslActionId);
    });
  }

  function changeHttps(host: ProjectDomain, useSsl: boolean) {
    void run(async () => {
      if (!useSsl && !(await confirm({ title: `Allow HTTP for ${host.domain}?`,
        description: "Clients can connect without encryption.", confirmLabel: "Allow HTTP", destructive: true }))) return;
      updateHost(await api.setProjectDomainSsl(project.id, host.id, useSsl));
    });
  }

  function updateCertificate(host: ProjectDomain, kind: "issue" | "renew" | "delete") {
    void run(async () => {
      if (kind === "delete" && !(await confirm({ title: `Remove the certificate for ${host.domain}?`,
        description: "HTTPS will fail until a certificate is issued again.", confirmLabel: "Remove certificate", destructive: true }))) return;
      setCertErrors((current) => ({ ...current, [host.id]: "" }));
      const result = kind === "issue" ? await issueProjectDomainSsl(project.id, host.id) : await certbotAction(host.domain, kind);
      if (!result?.ok) setCertErrors((current) => ({ ...current, [host.id]: result?.log || "The certificate operation failed." }));
      else if (kind === "issue") updateHost({ ...host, useSsl: true });
    });
  }

  function reachability(host: ProjectDomain) {
    if (!host.service || !host.containerPort) return "No route configured";
    if (health.error) return "Check unavailable";
    if (health.data?.status === "nginx-unavailable") return "Nginx unavailable";
    const result = health.data?.routes?.find((route) => route.domain === host.domain);
    if (result) return result.reachable ? "Service reachable" : FAILURE_LABEL[result.failure ?? "probe-failed"] ?? "Service unreachable";
    return health.isFetching ? "Checking…" : "No sample";
  }

  function latestCertificateAction(domain: string): ActionRecord | null {
    return certbot.actions.filter((action) => action.meta?.["domain"] === domain)
      .reduce<ActionRecord | null>((latest, action) => !latest || action.startedAt > latest.startedAt ? action : latest, null);
  }

  return <>
    <section className="card" aria-labelledby="http-hostnames-heading">
      <h2 id="http-hostnames-heading" className="card-title"><Globe size={14} />HTTP hostnames</h2>
      <Stack gap={4}>
        <Prose>Add a hostname for HTTP or HTTPS traffic to a Compose service. Point its DNS records to this VPS and allow time for changes to propagate.</Prose>
        <nav className="form-actions" aria-label="Hostname controls">
          {hasRoutes && <Button type="button" variant="outline" size="sm" disabled={health.isFetching} onClick={() => void health.refetch()}>
            {health.isFetching ? <Loader size={13} className="spin" /> : <RefreshCw size={13} />} Check routes
          </Button>}
          <Link className="ext-link text-sm" to="/settings/domains?domainTab=dns">DNS settings</Link>
        </nav>
        {hasRoutes && <Hint>Route checks run from Nginx to the service. Verify public DNS with your DNS provider.</Hint>}
        {hasRoutes && !health.error && health.data?.status === "nginx-unavailable" && (
          <Alert variant="destructive"><AlertDescription>{health.data.summary}</AlertDescription></Alert>
        )}
        {domains.length === 0 ? <Hint>No HTTP hostnames yet.</Hint> : (
          <Stack gap={2}>
            {domains.map((host) => <div key={host.id} className="grid gap-2 min-w-0">
              <DomainRow domain={host} cert={certbot.entries.find((entry) => entry.domain === host.domain) ?? null} certRecord={latestCertificateAction(host.domain)}
                certbotAvailable={certbot.available} reachability={reachability(host)} busy={busy}
                onToggleSsl={(value) => changeHttps(host, value)} onIssue={() => updateCertificate(host, "issue")}
                onCertAction={(kind) => updateCertificate(host, kind)} onRemove={() => removeHostname(host)}
                onEdit={() => {
                  setRename(null); setHttpIngress(null); setRawIngress(null);
                  setRoute({ host, target: host.service && host.containerPort ? `${host.service}:${host.containerPort}` : "" });
                  setError("");
                }}
                onRename={() => {
                  setRoute(null); setHttpIngress(null); setRawIngress(null);
                  setRename({ host, draft: { value: "", baseId: host.managedDomainId, allowHttp: !host.useSsl, canonical: host.redirectApex ? "www" : "apex" } });
                  setError("");
                }} />
              <div className="flex items-center flex-wrap gap-2 text-sm">
                <Hint>Request body: {host.maxRequestBodyBytes == null ? "Proxy default" : `${host.maxRequestBodyBytes / (1024 * 1024)} MiB`}</Hint>
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => {
                  setRename(null); setRoute(null); setRawIngress(null); setError("");
                  setHttpIngress({ host, size: host.maxRequestBodyBytes == null ? "" : String(host.maxRequestBodyBytes / (1024 * 1024)) });
                }}>HTTP ingress</Button>
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => openRawIngress(host)}>Advanced proxy</Button>
              </div>
              {rawIngress?.host.id === host.id && <form className="rounded border border-border p-3 grid gap-3" onSubmit={(event) => { event.preventDefault(); saveRawIngress(); }}>
                <h3 className="text-sm font-semibold">Advanced proxy for {host.domain}</h3>
                <Hint>Administrator only. These directives run inside the shared Nginx instance.</Hint>
                <Field label="Extra Nginx directives" htmlFor="domain-extra-config" hint="Inserted inside the default proxy location. Configure body size in HTTP ingress.">
                  <Textarea id="domain-extra-config" className="font-mono text-xs" rows={4} maxLength={4000} value={rawIngress.extraConfig} disabled={busy} onChange={(event) => setRawIngress({ ...rawIngress, extraConfig: event.target.value })} />
                </Field>
                <Field label="Extra Nginx blocks" htmlFor="domain-extra-blocks" hint="Inserted in the HTTPS server. Use {{PORT}} for the Compose container port.">
                  <Textarea id="domain-extra-blocks" className="font-mono text-xs" rows={5} maxLength={8000} value={rawIngress.extraBlocks} disabled={busy} onChange={(event) => setRawIngress({ ...rawIngress, extraBlocks: event.target.value })} />
                </Field>
                {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
                <div className="form-actions"><Button type="submit" disabled={busy}>Apply proxy config</Button>
                  <Button type="button" variant="outline" disabled={busy} onClick={() => { setRawIngress(null); setError(""); }}>Cancel</Button></div>
              </form>}
              {httpIngress?.host.id === host.id && <form className="rounded border border-border p-3 grid gap-3" onSubmit={(event) => { event.preventDefault(); saveHttpIngress(); }}>
                <Field label="Maximum request body (MiB)" htmlFor="domain-body-size" hint="Leave empty to use the proxy default. Maximum 1024 MiB.">
                  <Input id="domain-body-size" type="number" min="0" max="1024" step="any" value={httpIngress.size} disabled={busy} onChange={(event) => setHttpIngress({ host, size: event.target.value })} />
                </Field>
                {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
                <div className="form-actions"><Button type="submit" disabled={busy}>Apply ingress policy</Button>
                  <Button type="button" variant="outline" disabled={busy} onClick={() => { setHttpIngress(null); setError(""); }}>Cancel</Button></div>
              </form>}
              {certErrors[host.id] && <Alert variant="destructive"><AlertDescription>
                <details><summary>Route or certificate needs attention for {host.domain}</summary>
                  <pre className="output-block">{certErrors[host.id]}</pre>
                </details>
              </AlertDescription></Alert>}
              {rename?.host.id === host.id && <form className="rounded border border-border p-3 grid gap-3" onSubmit={(event) => { event.preventDefault(); renameHostname(); }}>
                <h3 className="text-sm font-semibold wrap-anywhere">Rename {host.domain}</h3>
                <div className="form-fields">
                  <HostnameFields id="rename-hostname" draft={rename.draft} setDraft={(draft) => setRename({ host, draft })} bases={bases} disabled={busy} />
                </div>
                {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
                <div className="form-actions">
                  <Button type="submit" disabled={busy || !rename.draft.value.trim()}>Rename</Button>
                  <Button type="button" variant="outline" disabled={busy} onClick={() => { setRename(null); setError(""); }}>Cancel rename</Button>
                </div>
              </form>}
              {route?.host.id === host.id && <form className="rounded border border-border p-3 grid gap-3" onSubmit={(event) => { event.preventDefault(); saveRoute(); }}>
                <h3 className="text-sm font-semibold wrap-anywhere">Route for {host.domain}</h3>
                <Field label="Compose service and container port" htmlFor="route-hostname-target">
                  <ProjectIngressSelect id="route-hostname-target" projectId={project.id} composeFile={project.composeFile} refreshKey={project.updatedAt}
                    value={route.target} onValueChange={(target) => setRoute({ host, target })} disabled={busy} />
                </Field>
                {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
                <div className="form-actions">
                  <Button type="submit" disabled={busy || !route.target || route.target === `${host.service}:${host.containerPort}`}>Save route</Button>
                  <Button type="button" variant="outline" disabled={busy} onClick={() => { setRoute(null); setError(""); }}>Cancel route edit</Button>
                </div>
              </form>}
            </div>)}
          </Stack>
        )}
        <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); addHostname(); }}>
          <h3 className="text-sm font-semibold">Add a hostname</h3>
          <div className="form-fields">
            <HostnameFields id="add-hostname" draft={draft} setDraft={setDraft} bases={bases} disabled={busy} />
            <Field label="Compose service and container port" htmlFor="add-hostname-target" className="col-span-full">
              <ProjectIngressSelect id="add-hostname-target" projectId={project.id} composeFile={project.composeFile} refreshKey={project.updatedAt}
                value={target} onValueChange={setTarget} disabled={busy} />
            </Field>
          </div>
          <div className="form-actions"><Button type="submit" disabled={busy || !draft.value.trim() || !target}>
            {busy ? <Loader size={13} className="spin" /> : <Plus size={13} />} Add hostname
          </Button></div>
          {error && !route && !rename && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          {message && <Hint role="status">{message}</Hint>}
        </form>
      </Stack>
    </section>
    <ProjectCertificates projectId={project.id} />
  </>;
}
