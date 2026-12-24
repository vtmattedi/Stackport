import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Copy, Loader } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../../api/client";
import { AppSelect } from "../../../components/AppSelect";
import { useConfirm } from "../../../components/ConfirmDialog";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Panel } from "../../../components/ui/panel";
import { Segmented } from "../../../components/ui/segmented";
import { useSystemSelector } from "../../../context/SystemContext";
import { copyText } from "../../../lib/copy";
import { SwitchRow } from "../../project/settings/parts";
import parts from "../parts.module.scss";
import { TOKENS_KEY } from "./Tokens";

export type TokenPurpose = "tools" | "status";
const EXPIRY = [{ value: "30", label: "30 days" }, { value: "90", label: "90 days" }, { value: "365", label: "1 year" }];
const sameNames = (a: (string | null)[], b: (string | null)[]) => a.length === b.length && a.every((value, index) => value === b[index]);

/** Makes a token and shows it, once, in the same panel. */
export function NewToken({ initialPurpose, onClose }: { initialPurpose: TokenPurpose; onClose: () => void }) {
  const confirm = useConfirm();
  const cache = useQueryClient();
  const names = useSystemSelector((snap) => (snap.projects ?? []).map((project) => project.groupName), sameNames);
  const groups = [...new Set(names.filter((name): name is string => !!name))].sort((a, b) => a.localeCompare(b));
  const [purpose, setPurpose] = useState(initialPurpose);
  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState("90");
  const [write, setWrite] = useState(false);
  const [logs, setLogs] = useState(false);
  const [actionLogs, setActionLogs] = useState(false);
  const [dnsRead, setDnsRead] = useState(false);
  const [dnsWrite, setDnsWrite] = useState(false);
  const [group, setGroup] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [token, setToken] = useState<string | null>(null);

  const status = purpose === "status";
  const canLimit = status || write || logs || actionLogs;
  const limited = canLimit && group !== "";
  const dns = !status && !limited && (dnsRead || dnsWrite);

  async function create(event: FormEvent) {
    event.preventDefault();
    setError("");
    // Zones are shared by every project, so the server wants a separate yes for them.
    if (dns && !(await confirm({ title: dnsWrite ? "Let it ask for DNS changes?" : "Let it read DNS records?", description: dnsWrite ? "It can ask for changes in every domain that allows DNS edits. Nothing changes until you approve the request." : "It can read the records of every domain that allows DNS edits.", confirmLabel: "Allow" }))) return;
    setBusy(true);
    try {
      const days = expiry === "never" ? null : Number(expiry);
      const made = status ? await api.createApiToken(name.trim(), days, "status", limited ? group : null)
        : await api.createApiToken(name.trim(), days, write ? "write" : "read", limited ? group : null, logs, actionLogs, { dnsReadConfirmed: dns && dnsRead, dnsWriteConfirmed: dns && dnsWrite });
      setToken(made.token);
      void cache.invalidateQueries({ queryKey: TOKENS_KEY });
    } catch (failure) { setError(failure instanceof Error ? failure.message : "The token was not made."); }
    finally { setBusy(false); }
  }

  if (token) return (
    <Panel open onOpenChange={(open) => { if (!open) onClose(); }} title="Copy the token now" description="It is not shown again."
      footer={<div className={parts.footer}><Button type="button" variant="outline" onClick={onClose}>Done</Button><Button type="button" onClick={() => void copyText(token, "Token")}><Copy size={14} />Copy</Button></div>}>
      <code className={`${parts.snippet} block select-all break-all`}>{token}</code>
    </Panel>
  );
  return (
    <Panel open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="New token"
      footer={<div className={parts.footer}><Button type="submit" form="token-form" disabled={busy || !name.trim()}>{busy && <Loader size={14} className="spin" />}Make token</Button></div>}>
      <form id="token-form" className={parts.form} onSubmit={(event) => void create(event)}>
        <Segmented<TokenPurpose> label="What it is for" value={purpose} onChange={(next) => { setPurpose(next); if (next === "status" && expiry === "never") setExpiry("90"); }} options={[{ value: "tools", label: "Assistant or script" }, { value: "status", label: "Live status" }]} />
        <Field label="Name" htmlFor="token-name"><Input id="token-name" value={name} maxLength={80} required placeholder={status ? "Home dashboard" : "Laptop"} onChange={(event) => setName(event.target.value)} /></Field>
        {!status && <div className="grid gap-4">
          <SwitchRow title="Change projects" hint="Deploy, restart, edit settings. Off means it only reads, including the names of variables." checked={write} onChange={setWrite} />
          <SwitchRow title="Read container logs" hint="Apps sometimes print private data in them." checked={logs} onChange={setLogs} />
          <SwitchRow title="Read deploy logs" hint="Build output can hold private data." checked={actionLogs} onChange={setActionLogs} />
          {!limited && <>
            <SwitchRow title="Read DNS records" checked={dnsRead} onChange={setDnsRead} />
            <SwitchRow title="Ask for DNS changes" hint={<>You approve each one under <Link className="ext-link" to="/domains/base">Domains</Link>.</>} checked={dnsWrite} onChange={setDnsWrite} />
          </>}
        </div>}
        {canLimit && groups.length > 0 && <Field label={status ? "Which projects it sees" : "Which projects it may change or read logs of"} htmlFor="token-group"><AppSelect id="token-group" value={group} onValueChange={setGroup} options={[{ value: "", label: "All projects" }, ...groups.map((value) => ({ value, label: `Only ${value}` }))]} /></Field>}
        {status && limited && <p className="text-sm text-[var(--dim)]">Numbers about the server itself are left out.</p>}
        {!status && limited && <p className="text-sm text-[var(--dim)]">DNS access is only possible for all projects, because domains are shared.</p>}
        <Field label="Works for" htmlFor="token-expiry"><AppSelect id="token-expiry" value={expiry} onValueChange={setExpiry} options={status ? EXPIRY : [...EXPIRY, { value: "never", label: "Never expires" }]} /></Field>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </form>
    </Panel>
  );
}
