import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, KeyRound, Loader, MoreHorizontal, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { api, ApiError } from "../../../api/client";
import type { GithubSettings } from "../../../api/types";
import { useConfirm } from "../../../components/ConfirmDialog";
import { SecretInput } from "../../../components/SecretInput";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Menu, MenuItem, MenuSeparator } from "../../../components/ui/menu";
import { Panel } from "../../../components/ui/panel";
import { Textarea } from "../../../components/ui/textarea";
import { notify } from "../../../lib/notify";
import { Group } from "../parts";
import parts from "../parts.module.scss";
import { AppSetup, MODULE_LABEL } from "./AppSetup";
import { ImportPanel, type ImportScan } from "./ImportPanel";

const RETURN_PARAMS = ["error", "registered", "linked", "installed"];

/** The GitHub App and the accounts it is installed on, or the form that creates it. */
export function GithubApp() {
  const confirm = useConfirm();
  const [settings, setSettings] = useState<GithubSettings | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [scan, setScan] = useState<ImportScan | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [params, setParams] = useSearchParams();
  const announced = useRef(false);

  const load = useCallback(async () => {
    try { setSettings(await api.getGithubSettings()); setError(""); }
    catch (failure) { setError(failure instanceof ApiError ? failure.message : "The GitHub settings could not be read."); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // GitHub sends the browser back here with what happened: say it once and clean the address.
  useEffect(() => {
    if (announced.current || !settings || !RETURN_PARAMS.some((key) => params.get(key))) return;
    announced.current = true;
    const failure = params.get("error");
    if (failure) notify.error(new Error(failure), "GitHub");
    else if (params.get("registered")) notify.success("GitHub is connected. Next, choose the account to install it on.");
    else if (params.get("linked")) notify.success("Account confirmed.");
    else notify.success("Installed. Next, confirm that the account is yours.");
    const next = new URLSearchParams(params);
    for (const key of RETURN_PARAMS) next.delete(key);
    setParams(next, { replace: true });
  }, [params, settings, setParams]);

  async function run(label: string, work: () => Promise<void>) {
    setBusy(label);
    try { await work(); await load(); }
    catch (failure) { notify.error(failure, "GitHub"); }
    finally { setBusy(""); }
  }
  async function forget() {
    if (!(await confirm({ title: "Disconnect GitHub?", description: "This server forgets the App and its keys. Delete the App on GitHub as well if you no longer need it. Projects that deploy through it have to be changed first.", confirmLabel: "Disconnect", destructive: true }))) return;
    await run("forget", async () => { await api.forgetGithubApp(); notify.success("GitHub is disconnected."); });
  }

  if (!settings) return <Group id="connection" title="GitHub"><div className={parts.list}><p className={parts.empty} role={error ? "alert" : undefined}>{error || "Loading…"} {error && <Button type="button" variant="outline" size="sm" onClick={() => void load()}>Try again</Button>}</p></div></Group>;
  const { app, installations, preflight } = settings;
  if (!app) return <AppSetup settings={settings} />;

  const onGithub = app.htmlUrl.replace("/apps/", "/settings/apps/");
  const unconfirmed = installations.some(({ status }) => status === "unlinked");
  const spin = (label: string, icon: React.ReactNode) => busy === label ? <Loader size={14} className="spin" /> : icon;
  const link = () => void run("link", async () => { window.location.href = (await api.startGithubLink()).authorizeUrl; });
  return (
    <>
      <Group id="connection" title="GitHub">
        <ul className={parts.list}><li className={parts.row}>
          <span>{app.name}<small>{app.isPublic ? "Public" : "Private"} App of {app.ownerLogin}</small></span>
          <span>{app.modules.length === 0 ? "Reads code and hears about pushes" : app.modules.map((name) => MODULE_LABEL[name]?.title ?? name).join(", ")}</span>
          <span className={parts.tools}><Menu label="GitHub App actions" trigger={<Button type="button" variant="ghost" size="icon" aria-label="GitHub App actions" disabled={!!busy}><MoreHorizontal size={17} /></Button>}>
            <MenuItem onSelect={() => window.open(onGithub, "_blank", "noreferrer")}><ExternalLink size={15} />Open on GitHub</MenuItem>
            <MenuItem onSelect={() => setReplacing(true)}><KeyRound size={15} />Replace key or secret</MenuItem>
            <MenuSeparator />
            <MenuItem danger onSelect={() => void forget()}><Trash2 size={15} />Disconnect</MenuItem>
          </Menu></span>
          {settings.domainDrift && <p className={parts.note} data-bad="">GitHub still sends to {app.registeredOrigin}, but this server is now at {preflight.origin}. Change the webhook, callback and setup addresses in <a className="ext-link" href={onGithub} target="_blank" rel="noreferrer">the App's settings</a>.</p>}
        </li></ul>
      </Group>

      <Group id="accounts" title="Accounts" description="Where the App may read repositories." actions={<>
        <Button type="button" variant="outline" disabled={!!busy} onClick={() => void run("sync", async () => { await api.syncGithubInstallations(); })}>{spin("sync", <RefreshCw size={14} />)}Look again</Button>
        <Button type="button" variant={installations.length === 0 ? "default" : "outline"} asChild><a href={`${app.htmlUrl}/installations/new`} target="_blank" rel="noreferrer"><Plus size={15} />Add an account</a></Button>
      </>}>
        <ul className={parts.list}>
          {installations.length === 0 && <li className={parts.empty}>None yet. Add the account or organization that owns your repositories.</li>}
          {installations.map(({ installationId: id, accountLogin, accountType, status, repositoryCount }) => (
            <li key={id} className={parts.row}>
              <span>{accountLogin}<small>{accountType}</small></span>
              <span>{status === "linked" ? repositoryCount === 0 ? "No repositories. Check the App's access on GitHub." : `${repositoryCount} ${repositoryCount === 1 ? "repository" : "repositories"}` : status === "unlinked" ? "Not confirmed as yours yet" : status}</span>
              <span className={parts.tools}>
                {status === "linked" ? <>
                  <Button type="button" variant="outline" size="sm" disabled={!!busy} aria-label={`Import repositories from ${accountLogin}`} onClick={() => void run(`scan-${id}`, async () => {
                    const { entries, truncated, warning } = await api.scanGithubInstallation(id);
                    setScan({ installationId: id, account: accountLogin, entries, truncated, warning });
                  })}>{spin(`scan-${id}`, null)}Import</Button>
                  <Button type="button" variant="ghost" size="icon" disabled={!!busy} title="Read the list again" aria-label={`Read the repositories of ${accountLogin} again`} onClick={() => void run(`refresh-${id}`, async () => {
                    const { repositories } = await api.refreshGithubInstallation(id);
                    notify.success(`${repositories} ${repositories === 1 ? "repository" : "repositories"}.`);
                  })}>{spin(`refresh-${id}`, <RefreshCw size={15} />)}</Button>
                </> : status === "unlinked" && <Button type="button" size="sm" disabled={!!busy} onClick={link}>{spin("link", null)}Confirm</Button>}
              </span>
            </li>
          ))}
        </ul>
        {installations.length > 0 && !unconfirmed && <p className="text-sm text-[var(--dim)]">Is an account missing? <button type="button" className="ext-link" disabled={!!busy} onClick={link}>Sign in with GitHub</button> to confirm it is yours.</p>}
      </Group>
      {scan && <ImportPanel scan={scan} onClose={() => setScan(null)} onImported={() => void load()} />}
      {replacing && <KeyPanel onGithub={onGithub} onClose={() => setReplacing(false)} onSaved={load} />}
    </>
  );
}

function KeyPanel({ onGithub, onClose, onSaved }: { onGithub: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const [key, setKey] = useState("");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.rotateGithubCredentials({ ...(key.trim() ? { privateKey: key.trim() } : {}), ...(secret ? { webhookSecret: secret } : {}) });
      await onSaved();
      notify.success("Replaced.");
      onClose();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Nothing was replaced."); setBusy(false); }
  }
  return (
    <Panel open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Replace key or secret" description={<>Make a new one in <a className="ext-link" href={onGithub} target="_blank" rel="noreferrer">the App's settings</a> and paste it here.</>}
      footer={<div className={parts.footer}><Button type="submit" form="github-key-form" disabled={busy || (!key.trim() && !secret)}>{busy && <Loader size={14} className="spin" />}Replace</Button></div>}>
      <form id="github-key-form" className={parts.form} onSubmit={(event) => void save(event)}>
        <Field label="Private key" optional htmlFor="github-new-key" hint="Tried with GitHub first. A wrong key changes nothing."><Textarea id="github-new-key" rows={6} className="font-mono text-xs" value={key} spellCheck={false} autoComplete="off" onChange={(event) => setKey(event.target.value)} /></Field>
        <Field label="Webhook secret" optional htmlFor="github-new-secret" hint="Set the same one on GitHub. Stackport cannot check it."><SecretInput id="github-new-secret" value={secret} onChange={setSecret} autoComplete="off" /></Field>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </form>
    </Panel>
  );
}
