import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis, ExternalLink, FolderDot, Loader, Mail, Pencil, Plus, RefreshCw, Route, Search, ShieldCheck, Trash2 } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import type { Instance, ProjectDomain } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { ServiceError } from "../../components/ServiceError";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuSeparator } from "../../components/ui/menu";
import { Segmented } from "../../components/ui/segmented";
import { waitForActionResult } from "../../context/ActionTracker";
import { useSystem } from "../../context/SystemContext";
import { certificateWork, hostnameRows, matchesHostname, type HostnameFilter, type HostnameRow } from "../../lib/hostnames";
import { certificateNote } from "../../lib/ingress";
import { notify } from "../../lib/notify";
import { HostnamePanel, type HostnameTask, type SavedHostname } from "../project/HostnamePanel";
import rowStyles from "../project/Ingress.module.scss";
import listStyles from "../projects/ProjectList.module.scss";
import { CertificateEmailPanel } from "./CertificateEmail";

type CertificateOp = "issue" | "renew" | "delete";
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** Domains > Hostnames: every hostname once, with its certificate, where it goes, and what can be done about it. */
export default function HostnamesPage() {
  const { system, instances, refreshSystem, certbotAction, issueProjectDomainSsl } = useSystem();
  const queries = useQueryClient();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const hostnames = useQuery({ queryKey: ["hostnames"], queryFn: api.getHostnames });
  const managed = useQuery({ queryKey: ["managed-domains"], queryFn: api.getManagedDomains });
  const [filter, setFilter] = useState<HostnameFilter>("all");
  const [task, setTask] = useState<{ task: HostnameTask; instance: Instance | null } | null>(null);
  const [emailOpen, setEmailOpen] = useState(false);
  const [working, setWorking] = useState<ReadonlySet<string>>(new Set());
  const [bulk, setBulk] = useState(false);
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map());

  const certbot = system?.certbot;
  const app = system?.nginx?.layer?.app;
  const consoleDomain = app?.enabled ? app.domain : "";
  const canIssue = !!certbot?.available && !!certbot.emailConfigured;
  const rows = useMemo(() => hostnameRows(hostnames.data?.hostnames ?? [], certbot?.entries ?? [], consoleDomain), [hostnames.data, certbot?.entries, consoleDomain]);
  const work = certificateWork(rows);

  const linked = params.get("q") ?? "";
  const [search, setSearch] = useState(linked);
  useEffect(() => { setSearch(linked); }, [linked]);
  function type(value: string) {
    setSearch(value);
    setParams((current) => { const next = new URLSearchParams(current); if (value) next.set("q", value); else next.delete("q"); return next; }, { replace: true });
  }
  const shown = rows.filter((row) => matchesHostname(row, filter, search));
  const total = (which: HostnameFilter) => rows.filter((row) => matchesHostname(row, which, "")).length;

  function refresh() {
    refreshSystem();
    void queries.invalidateQueries({ queryKey: ["hostnames"] });
  }

  const setFailure = (domain: string, text: string | null) => setFailures((current) => {
    const next = new Map(current);
    if (text === null) next.delete(domain); else next.set(domain, text);
    return next;
  });

  /** Runs one certificate request; its failure stays on the hostname's row. */
  async function certificate(row: HostnameRow, op: CertificateOp): Promise<boolean> {
    setFailure(row.domain, null);
    setWorking((current) => new Set(current).add(row.domain));
    try {
      const result = op === "issue" && row.host ? await issueProjectDomainSsl(row.host.instanceId, row.host.id) : await certbotAction(row.domain, op);
      if (!result?.ok) setFailure(row.domain, result?.log || "No output was kept.");
      return !!result?.ok;
    } catch (error) {
      setFailure(row.domain, error instanceof Error ? error.message : "The request could not be started.");
      return false;
    } finally {
      setWorking((current) => { const next = new Set(current); next.delete(row.domain); return next; });
      refresh();
    }
  }

  async function remove(row: HostnameRow) {
    if (await confirm({ title: `Delete the certificate of ${row.domain}?`, description: "HTTPS stops working there until a new one is issued.", confirmLabel: "Delete certificate", destructive: true })) await certificate(row, "delete");
  }

  /** One after another: Let's Encrypt limits how fast certificates can be asked for. */
  async function all(op: "issue" | "renew", domains: string[]) {
    const verb = op === "renew" ? "Renew" : "Get";
    if (!(await confirm({ title: `${verb} ${count(domains.length, "certificate")}?`, description: `${domains.join(", ")}. They run one after the other.`, confirmLabel: verb }))) return;
    setBulk(true);
    let worked = 0;
    for (const domain of domains) {
      const row = rows.find((item) => item.domain === domain);
      if (row && await certificate(row, op)) worked += 1;
    }
    setBulk(false);
    if (worked) notify.success(`${count(worked, "certificate")} ${op === "renew" ? "renewed" : "issued"}.`);
    if (worked < domains.length) notify.error(new Error("The reason is on each hostname."), `${count(domains.length - worked, "certificate")} failed`);
  }

  async function edit(row: HostnameRow, kind: "rename" | "route") {
    const instance = instances?.find(({ id }) => id === row.host?.instanceId);
    if (!row.host || !instance) return;
    try {
      const host = (await api.listProjectDomains(instance.id)).find(({ id }) => id === row.host?.id);
      if (!host) throw new Error("It is no longer part of the project.");
      setTask({ task: { kind, host }, instance });
    } catch (error) {
      notify.error(error, `${row.domain} could not be opened`);
    }
  }

  /** A certificate asked for along with a hostname arrives later, or fails later. */
  async function saved(host: SavedHostname, message: string) {
    notify.success(message);
    refresh();
    if (!host.sslActionId) return;
    const result = await waitForActionResult(host.sslActionId).catch(() => null);
    if (result && !result.ok) setFailure(host.domain, result.log || "No output was kept.");
    refresh();
  }

  function hostnameRow(row: HostnameRow) {
    const { host, entry, domain } = row;
    const busy = working.has(domain);
    const target = host?.service && host.containerPort ? `${host.service}:${host.containerPort}` : null;
    const secure = host ? host.useSsl : row.isConsole ? !!app?.useSsl : true;
    const note = certificateNote(secure, entry);
    const has = !!entry?.hasCertificate;
    const op: CertificateOp = !has || entry?.status === "expired" ? "issue" : "renew";
    const failure = failures.get(domain);
    return (
      <li key={domain} className={rowStyles.row}>
        <span className={rowStyles.name}>
          {target || row.isConsole ? <a className="mono" href={`${secure ? "https" : "http"}://${domain}`} target="_blank" rel="noreferrer">{domain}</a> : <span className="mono">{domain}</span>}
          {host?.alsoAnswers && <small>{host.alsoAnswers} redirects here</small>}
        </span>
        <span className={rowStyles.fact}>
          {busy ? <span><Loader size={13} className="spin inline" /> Working on the certificate</span> : <span data-tone={note.tone}>{note.text}</span>}
          {!secure && has && <small>Plain HTTP is allowed</small>}
        </span>
        <span className={rowStyles.fact}>
          {host ? <><Link className="ext-link" to={`/instances/${host.instanceId}/domains`}>{host.projectName}</Link>{!host.isPrimary && <span className="text-[var(--dim)]"> {host.instanceName}</span>}
            <small className={target ? "mono" : undefined} data-tone={target ? undefined : "bad"}>{target ?? "Goes nowhere yet"}</small></>
            : row.isConsole ? <><Link className="ext-link" to="/domains/console">This console</Link></>
            : <span data-tone="idle">No project uses it</span>}
        </span>
        <span className={rowStyles.menu}>
          <Menu label={`Actions for ${domain}`} trigger={<Button type="button" variant="ghost" size="icon" aria-label={`Actions for ${domain}`} disabled={busy || bulk}><Ellipsis size={16} /></Button>}>
            {(target || row.isConsole) && <MenuItem onSelect={() => window.open(`${secure ? "https" : "http"}://${domain}`, "_blank", "noopener")}><ExternalLink />Open the site</MenuItem>}
            {host && <><MenuItem onSelect={() => void edit(row, "route")}><Route />Change where it goes</MenuItem>
              <MenuItem onSelect={() => void edit(row, "rename")}><Pencil />Rename</MenuItem>
              <MenuItem onSelect={() => navigate(`/instances/${host.instanceId}/domains`)}><FolderDot />Open in the project</MenuItem></>}
            {row.isConsole && <MenuItem onSelect={() => navigate("/domains/console")}><Pencil />Change the console's address</MenuItem>}
            {certbot?.available && <><MenuSeparator />
              <MenuItem disabled={op === "issue" && (!canIssue || (!!host && !target))} onSelect={() => void certificate(row, op)}><RefreshCw />{op === "issue" ? "Get a certificate" : "Renew the certificate"}</MenuItem>
              {has && <MenuItem danger onSelect={() => void remove(row)}><Trash2 />Delete the certificate</MenuItem>}</>}
          </Menu>
        </span>
        {failure !== undefined && <div className={rowStyles.output} role="alert">
          <p>The certificate for {domain} was not changed{has ? "; the one it has stays in use" : ", so https:// does not work there yet"}. Usually its DNS record does not point at this server. <button type="button" className="ext-link" onClick={() => void certificate(row, op)}>Try again</button></p>
          <details><summary>Details</summary><pre className="output-block">{failure}</pre></details>
        </div>}
      </li>
    );
  }

  return (
    <>
      {certbot && !certbot.available && <ServiceError service="Certificate management" reason={certbot.reason} />}
      {certbot?.available && !certbot.emailConfigured && <Alert><Mail size={14} /><AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <span>Certificates need an email address before the first one can be issued.</span><Button type="button" size="sm" onClick={() => setEmailOpen(true)}>Add an email</Button>
      </AlertDescription></Alert>}
      <div>
        <div className={listStyles.toolbar}>
          <div className={listStyles.search}><Search size={15} aria-hidden="true" /><Input type="search" value={search} onChange={(event) => type(event.target.value)} aria-label="Search hostnames" placeholder="Search hostname or project" /></div>
          <Segmented label="Show" value={filter} onChange={setFilter} options={[
            { value: "all", label: "All", count: rows.length }, { value: "attention", label: "Needs attention", count: total("attention") },
            { value: "missing", label: "No certificate", count: total("missing") }, { value: "ok", label: "Fine", count: total("ok") },
          ]} />
          <div className={listStyles.more}>
            {work.renew.length > 0 && <Button type="button" variant="outline" disabled={bulk} onClick={() => void all("renew", work.renew)}>{bulk ? <Loader size={14} className="spin" /> : <RefreshCw size={14} />}Renew {work.renew.length}</Button>}
            {work.issue.length > 0 && canIssue && <Button type="button" variant="outline" disabled={bulk} onClick={() => void all("issue", work.issue)}>{bulk ? <Loader size={14} className="spin" /> : <ShieldCheck size={14} />}Get {count(work.issue.length, "certificate")}</Button>}
            <Button type="button" onClick={() => setTask({ task: { kind: "add" }, instance: null })} disabled={!instances?.length || managed.isLoading}><Plus size={14} />Add hostname</Button>
          </div>
        </div>
        <section className={rowStyles.card} aria-label="Hostnames">
          {hostnames.error && !hostnames.data ? <p className={rowStyles.empty} role="alert">{hostnames.error.message}</p>
            : hostnames.isPending ? <p className={rowStyles.empty}>Loading hostnames…</p>
            : rows.length === 0 ? <p className={rowStyles.empty}>No hostname yet. Add one to open a project from the internet.</p>
            : shown.length === 0 ? <p className={rowStyles.empty}>No hostname matches.</p>
            : <ul>{shown.map(hostnameRow)}</ul>}
        </section>
      </div>
      {certbot?.emailConfigured && <p className="text-sm text-[var(--dim)]">Certificates are requested with {certbot.email || "a saved address"}. <button type="button" className="ext-link" onClick={() => setEmailOpen(true)}>Change</button></p>}
      {emailOpen && <CertificateEmailPanel email={certbot?.email ?? ""} onClose={() => setEmailOpen(false)} />}
      {task && <HostnamePanel task={task.task} instance={task.instance} choices={instances ?? []} bases={managed.data?.domains ?? []} onClose={() => setTask(null)}
        onAdded={(host) => void saved(host, `${host.domain} added.`)}
        onRenamed={(_all: ProjectDomain[]) => { notify.success("Hostname renamed."); refresh(); }}
        onRouted={(host) => void saved(host, `${host.domain} now goes to ${host.service}:${host.containerPort}.`)} />}
    </>
  );
}
