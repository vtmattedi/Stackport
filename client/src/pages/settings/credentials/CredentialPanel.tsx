import { useState, type FormEvent } from "react";
import { Loader } from "lucide-react";
import { api } from "../../../api/client";
import { SecretInput } from "../../../components/SecretInput";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Panel } from "../../../components/ui/panel";
import { Segmented } from "../../../components/ui/segmented";
import parts from "../parts.module.scss";

export type CredentialKind = "github" | "api_key" | "hostinger";
export const KINDS: Record<CredentialKind, { label: string; alias: string; secret: string; purpose: string }> = {
  github: { label: "GitHub", alias: "github-myrepo", secret: "Token", purpose: "Lets Stackport read a private repository." },
  api_key: { label: "Email", alias: "resend-key", secret: "API key", purpose: "Lets Stackport send email alerts." },
  hostinger: { label: "Hostinger", alias: "hostinger", secret: "API token", purpose: "For registered domains and VPS traffic." },
};
export const isCredentialKind = (value: string | null): value is CredentialKind => value === "github" || value === "api_key" || value === "hostinger";

export function CredentialPanel({ kind, onKindChange, onClose, onSaved }: { kind: CredentialKind; onKindChange: (kind: CredentialKind) => void; onClose: () => void; onSaved: () => void }) {
  const [alias, setAlias] = useState("");
  const [username, setUsername] = useState("");
  const [secret, setSecret] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const details = KINDS[kind];

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await api.createCredential({ type: kind, alias: alias.trim(), ...(kind === "github" ? { username: username.trim() } : {}), secret, description: description.trim() || undefined });
      onSaved();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "It was not saved."); setSaving(false); }
  }
  return (
    <Panel open onOpenChange={(open) => { if (!open && !saving) onClose(); }} title="Add a credential" description={details.purpose}
      footer={<div className={parts.footer}><Button type="submit" form="credential-form" disabled={saving || !alias.trim() || !secret || (kind === "github" && !username.trim())}>{saving && <Loader size={14} className="spin" />}Save</Button></div>}>
      <form id="credential-form" className={parts.form} onSubmit={(event) => void save(event)}>
        <Segmented<CredentialKind> label="What it is for" value={kind} onChange={(next) => { onKindChange(next); setSecret(""); setError(""); }} options={Object.entries(KINDS).map(([value, { label }]) => ({ value: value as CredentialKind, label }))} />
        <Field label="Name" htmlFor="credential-alias" hint="Letters, numbers, hyphens and underscores."><Input id="credential-alias" value={alias} required maxLength={64} disabled={saving} placeholder={details.alias} onChange={(event) => setAlias(event.target.value)} /></Field>
        {kind === "github" && <Field label="GitHub username" htmlFor="credential-username"><Input id="credential-username" value={username} required maxLength={100} disabled={saving} autoCapitalize="none" onChange={(event) => setUsername(event.target.value)} /></Field>}
        <Field label={details.secret} htmlFor="credential-secret" hint={kind === "github" ? <><a className="ext-link" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">Create a fine-grained token</a> with <strong>Contents: read</strong>. Add <strong>Webhooks: read and write</strong> if Stackport should set up webhooks.</> : undefined}>
          <SecretInput id="credential-secret" autoComplete="new-password" value={secret} onChange={setSecret} disabled={saving} required clearable />
        </Field>
        <Field label="Note" htmlFor="credential-description" optional><Input id="credential-description" value={description} maxLength={200} disabled={saving} onChange={(event) => setDescription(event.target.value)} /></Field>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </form>
    </Panel>
  );
}
