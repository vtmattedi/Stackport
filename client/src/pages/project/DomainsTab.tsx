import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Globe, Loader, Lock, LockOpen, Pencil, Plus, RefreshCw, Route, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { ProjectDomain } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuSeparator } from "../../components/ui/menu";
import { waitForActionResult } from "../../context/ActionTracker";
import { jsonEqual, useSystemActions, useSystemSelector } from "../../context/SystemContext";
import { certificateNote, routeFailure } from "../../lib/ingress";
import { notify } from "../../lib/notify";
import { HostnamePanel, type HostnameTask, type SavedHostname } from "./HostnamePanel";
import { useProjectPage } from "./ProjectContext";
import { ProjectCertificates } from "./ProjectCertificates";
import { PublicTcpSection } from "./PublicTcpSection";
import styles from "./Ingress.module.scss";

type Tone = "ok" | "warn" | "bad" | "idle";

/** Where a project is reached from outside: its hostnames, its open ports, and certificates it uses itself. */
export default function DomainsTab() {
  const { instance, setInstance, domains, setDomains } = useProjectPage();
  const confirm = useConfirm();
  const queries = useQueryClient();
  const { certbotAction, issueProjectDomainSsl, refreshSystem } = useSystemActions();
  const [task, setTask] = useState<HostnameTask | null>(null);
  const [busy, setBusy] = useState(false);
  const [certErrors, setCertErrors] = useState<Record<number, string>>({});
  const managed = useQuery({ queryKey: ["managed-domains"], queryFn: api.getManagedDomains });
  const healthKey = ["project", instance.id, "ingress-health"];
  const hasRoutes = domains.some((host) => host.service && host.containerPort);
  const health = useQuery({ queryKey: healthKey, queryFn: () => api.getProjectIngressHealth(instance.id), enabled: hasRoutes, retry: false });

  const names = domains.map((host) => host.domain);
  const certbot = useSystemSelector((snap) => ({
    available: !!snap.system?.certbot?.available && !!snap.system.certbot.emailConfigured,
    entries: (snap.system?.certbot?.entries ?? []).filter((entry) => names.includes(entry.domain)),
    actions: (snap.systemActions.certbot ?? []).filter((entry) => names.includes(String(entry.meta?.["domain"] ?? ""))),
  }), jsonEqual);

  const setCertError = (host: ProjectDomain, text: string) => setCertErrors((current) => ({ ...current, [host.id]: text }));
  const checkRoutes = () => void queries.invalidateQueries({ queryKey: healthKey });

  async function run(work: () => Promise<void>, failure = "The hostname could not be changed") {
    if (busy) return;
    setBusy(true);
    try { await work(); }
    catch (error) { notify.error(error, failure); }
    finally { setBusy(false); }
  }

  function updateHost(updated: ProjectDomain) {
    setDomains((current) => current.map((domain) => (domain.id === updated.id ? updated : domain)));
    checkRoutes();
  }

  /** A certificate asked for along with a hostname arrives later, or fails later. */
  async function trackCertificate(host: SavedHostname) {
    if (!host.sslActionId) return;
    setCertError(host, "");
    try {
      const final = await waitForActionResult(host.sslActionId);
      if (!final.ok) setCertError(host, final.log || "No output was kept.");
    } catch (error) {
      setCertError(host, error instanceof Error ? error.message : "The request could not be followed.");
    } finally {
      refreshSystem();
    }
  }

  function added(created: SavedHostname) {
    setDomains((current) => [...current, created]);
    setInstance((current) => (current && current.healthCheckDomainId === null ? { ...current, healthCheckDomainId: created.id } : current));
    checkRoutes();
    notify.success(`${created.domain} added.`);
    void trackCertificate(created);
  }

  function remove(host: ProjectDomain) {
    void run(async () => {
      if (!(await confirm({ title: `Remove ${host.domain}?`, description: "It stops reaching this project. Its certificate is kept.", confirmLabel: "Remove", destructive: true }))) return;
      await api.removeProjectDomain(instance.id, host.id);
      const next = domains.find(({ id }) => id !== host.id)?.id ?? null;
      setDomains((current) => current.filter(({ id }) => id !== host.id));
      setInstance((current) => (current?.healthCheckDomainId === host.id ? { ...current, healthCheckDomainId: next } : current));
      checkRoutes();
      notify.success(`${host.domain} removed.`);
    });
  }

  function setHttps(host: ProjectDomain, useSsl: boolean) {
    void run(async () => {
      if (!useSsl && !(await confirm({ title: `Allow plain HTTP on ${host.domain}?`, description: "Visitors can then connect without encryption.", confirmLabel: "Allow HTTP", destructive: true }))) return;
      updateHost(await api.setProjectDomainSsl(instance.id, host.id, useSsl));
    });
  }

  function certificate(host: ProjectDomain, kind: "issue" | "renew" | "delete") {
    void run(async () => {
      if (kind === "delete" && !(await confirm({ title: `Delete the certificate of ${host.domain}?`, description: "HTTPS stops working there until a new one is issued.", confirmLabel: "Delete certificate", destructive: true }))) return;
      setCertError(host, "");
      const result = kind === "issue" ? await issueProjectDomainSsl(instance.id, host.id) : await certbotAction(host.domain, kind);
      if (!result?.ok) setCertError(host, result?.log || "No output was kept.");
      else if (kind === "issue") updateHost({ ...host, useSsl: true });
    }, "The certificate could not be changed");
  }

  function reach(host: ProjectDomain): { text: string; tone: Tone } {
    if (!host.service || !host.containerPort) return { text: "Goes nowhere yet", tone: "bad" };
    if (health.error) return { text: "Could not be checked", tone: "idle" };
    if (health.data?.status === "nginx-unavailable") return { text: "The proxy cannot reach it", tone: "bad" };
    const route = health.data?.routes?.find((item) => item.domain === host.domain);
    if (route) return route.reachable ? { text: "Answers the proxy", tone: "ok" } : { text: routeFailure(route.failure ?? null), tone: "bad" };
    return { text: health.isFetching ? "Checking" : "Not checked yet", tone: "idle" };
  }

  const working = (domain: string) => certbot.actions.some((action) => action.meta?.["domain"] === domain && action.status === "running");

  function hostRow(host: ProjectDomain) {
    const entry = certbot.entries.find((item) => item.domain === host.domain);
    const target = host.service && host.containerPort ? `${host.service}:${host.containerPort}` : null;
    const acting = working(host.domain);
    const needsCert = !entry || entry.status === "missing" || entry.status === "expired";
    const state = reach(host);
    const note = certificateNote(host.useSsl, entry);
    return (
      <li key={host.id} className={styles.row}>
        <span className={styles.name}>
          {target ? <a className="mono" href={`${host.useSsl ? "https" : "http"}://${host.domain}`} target="_blank" rel="noreferrer">{host.domain}</a> : <span className="mono">{host.domain}</span>}
          {host.redirectApex && <small>{host.domain.replace(/^www\./, "")} redirects here</small>}
        </span>
        <span className={styles.fact}>{target ? <span className="mono">{target}</span> : <Button type="button" variant="outline" size="sm" onClick={() => setTask({ kind: "route", host })}>Choose a container</Button>}
          <small data-tone={state.tone}>{state.text}</small></span>
        <span className={styles.fact}>{acting ? <span><Loader size={13} className="spin inline" /> Requesting a certificate</span> : <span data-tone={note.tone}>{note.text}</span>}
          {host.useSsl ? null : entry?.hasCertificate && <small>Plain HTTP is allowed</small>}</span>
        <span className={styles.menu}>
          <Menu label={`Actions for ${host.domain}`} trigger={<Button type="button" variant="ghost" size="icon" aria-label={`Actions for ${host.domain}`} disabled={busy}><Ellipsis size={16} /></Button>}>
            <MenuItem onSelect={() => setTask({ kind: "route", host })}><Route />Change where it goes</MenuItem>
            <MenuItem onSelect={() => setTask({ kind: "rename", host })}><Pencil />Rename</MenuItem>
            <MenuItem onSelect={() => setHttps(host, !host.useSsl)} disabled={acting}>{host.useSsl ? <><LockOpen />Allow plain HTTP</> : <><Lock />Require HTTPS</>}</MenuItem>
            {certbot.available && <MenuItem onSelect={() => certificate(host, needsCert ? "issue" : "renew")} disabled={acting || (needsCert && !target)}><RefreshCw />{needsCert ? "Get a certificate" : "Renew the certificate"}</MenuItem>}
            <MenuSeparator />
            {entry?.hasCertificate && <MenuItem danger onSelect={() => certificate(host, "delete")} disabled={acting}><LockOpen />Delete the certificate</MenuItem>}
            <MenuItem danger onSelect={() => remove(host)} disabled={acting}><Trash2 />Remove the hostname</MenuItem>
          </Menu>
        </span>
        {certErrors[host.id] && <div className={styles.output} role="alert">
          <p>The certificate for {host.domain} was not issued{entry?.hasCertificate ? "; the one it has stays in use" : ", so https:// does not work there yet"}. Usually its DNS record does not point at this server. <button type="button" className="ext-link" onClick={() => certificate(host, needsCert ? "issue" : "renew")}>Try again</button></p>
          <details><summary>Details</summary><pre className="output-block">{certErrors[host.id]}</pre></details>
        </div>}
      </li>
    );
  }

  return (
    <div className={styles.tab}>
      <section className={styles.card} aria-labelledby="hostnames-heading">
        <header>
          <div><h2 id="hostnames-heading">Hostnames</h2><p>Addresses people open in a browser. DNS records are under <Link className="ext-link" to="/domains/base">Domains</Link>.</p></div>
          <span className={styles.tools}>
            {hasRoutes && <Button type="button" variant="outline" size="icon" onClick={() => void health.refetch()} disabled={health.isFetching} aria-label="Check that the containers answer" title="Check that the containers answer"><RefreshCw size={15} className={health.isFetching ? "spin" : undefined} /></Button>}
            <Button type="button" onClick={() => setTask({ kind: "add" })} disabled={managed.isLoading}><Plus size={14} />Add hostname</Button>
          </span>
        </header>
        {health.data?.status === "nginx-unavailable" && <p className={styles.notice} role="alert">{health.data.summary}</p>}
        {domains.length === 0 ? <p className={styles.empty}><Globe size={14} className="mr-1.5 inline" aria-hidden="true" />No hostname yet, so nobody can open this project from the internet.</p> : <ul>{domains.map(hostRow)}</ul>}
      </section>
      <PublicTcpSection />
      <ProjectCertificates projectId={instance.id} />
      {task && <HostnamePanel key={task.kind} task={task} instance={instance} bases={managed.data?.domains ?? []} onClose={() => setTask(null)} onAdded={added}
        onRenamed={(all) => { setDomains(all); checkRoutes(); notify.success("Hostname renamed."); }}
        onRouted={(updated) => { updateHost(updated); notify.success(`${updated.domain} now goes to ${updated.service}:${updated.containerPort}.`); void trackCertificate(updated); }} />}
    </div>
  );
}
