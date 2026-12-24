import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader, Plus, ShieldCheck, Star, Trash2, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import type { CredentialUse, VaultCredential } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { SecretInput } from "../../components/SecretInput";
import { useConfirm } from "../../components/ConfirmDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Hint } from "../../components/ui/text";
import { formatShortDate } from "../../lib/format";
import { notify } from "../../lib/notify";
import { sourceControlPath } from "../../lib/sourceControl";
import styles from "./Credentials.module.scss";

const CREDENTIAL_TYPES = {
  github: { label: "GitHub", alias: "github-myrepo", secret: "GitHub personal access token", description: "Repository access" },
  api_key: { label: "API key", alias: "resend-api-key", secret: "Provider API key", description: "Email provider key" },
  hostinger: { label: "Hostinger", alias: "hostinger-api", secret: "Hostinger API token", description: "Domains and VPS traffic" },
};
type CreatableCredentialType = keyof typeof CREDENTIAL_TYPES;
const CREDENTIAL_TYPE_OPTIONS = Object.entries(CREDENTIAL_TYPES).map(([value, { label }]) => ({ value, label }));
const GROUPS = [...CREDENTIAL_TYPE_OPTIONS, { value: "backblaze_b2", label: "Backblaze B2" }, { value: "webhook", label: "Webhook" }];
const INVENTORY_KEY = ["credentials", "inventory"];

function isCreatableCredential(type: string): type is CreatableCredentialType {
  return CREDENTIAL_TYPE_OPTIONS.some(({ value }) => value === type);
}

function credentialUsePath(usage: CredentialUse): string | undefined {
  switch (usage.kind) {
    case "project": return usage.projectId === null ? undefined : "/projects/" + usage.projectId + "/settings";
    case "email": return "/settings/notifications";
    case "poller": return sourceControlPath("triggers");
    case "hostinger": return "/settings/credentials#hostinger";
    case "backup": return "/server/backups?backupTab=destinations";
    case "webhook": return undefined;
  }
}

function removalBlocker(credential: VaultCredential): CredentialUse | undefined {
  const kind = credential.type === "hostinger" ? "hostinger" : credential.type === "backblaze_b2" ? "backup" : null;
  return credential.uses?.find((usage) => usage.kind === kind);
}

function CredentialForm({ initialType, onSaved }: { initialType: CreatableCredentialType; onSaved: () => void }) {
  const [type, setType] = useState(initialType);
  const [alias, setAlias] = useState("");
  const [username, setUsername] = useState("");
  const [secret, setSecret] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const details = CREDENTIAL_TYPES[type];

  async function save() {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await api.createCredential({ type, alias: alias.trim(), ...(type === "github" ? { username: username.trim() } : {}),
        secret, description: description.trim() || undefined });
      setSecret("");
      onSaved();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save the credential.");
    } finally { setSaving(false); }
  }

  return (
    <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <fieldset className="form-fields min-w-0" disabled={saving}>
        <legend className="sr-only">Credential details</legend>
        <Field label="Provider or purpose" htmlFor="credential-type">
          <AppSelect id="credential-type" value={type} disabled={saving} options={CREDENTIAL_TYPE_OPTIONS} onValueChange={(value) => {
            if (isCreatableCredential(value)) { setType(value); setSecret(""); setError(""); }
          }} />
        </Field>
        <Field label="Alias" htmlFor="credential-alias" hint="Use letters, numbers, hyphens, or underscores.">
          <Input id="credential-alias" value={alias} required maxLength={64} aria-describedby="credential-alias-help" placeholder={details.alias}
            onChange={(event) => setAlias(event.target.value)} />
        </Field>
        {type === "github" && <Field label="Username" htmlFor="credential-username">
          <Input id="credential-username" value={username} required maxLength={100} placeholder="github-user" onChange={(event) => setUsername(event.target.value)} />
        </Field>}
        <Field label={type === "api_key" ? "API key" : "Token"} htmlFor="credential-secret" className="col-span-full">
          <SecretInput id="credential-secret" autoComplete="new-password" placeholder={details.secret} value={secret} onChange={setSecret}
            disabled={saving} required clearable />
        </Field>
        {type === "github" && <p className={styles.tokenHelp}>
          <a className="ext-link" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">Create a fine-grained token</a>{" "}
          for the repositories Stackport deploys, with <strong>Contents: read</strong>. Add <strong>Webhooks: read and write</strong> to let Stackport install deploy webhooks.
        </p>}
        <Field label="Description" htmlFor="credential-description" optional className="col-span-full">
          <Input id="credential-description" value={description} maxLength={200} placeholder={details.description}
            onChange={(event) => setDescription(event.target.value)} />
        </Field>
      </fieldset>
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      <div className="form-actions">
        <Button type="submit" disabled={saving}>{saving && <Loader size={13} className="spin" />} Save credential</Button>
        <Dialog.Close asChild><Button type="button" variant="outline" disabled={saving}>Cancel</Button></Dialog.Close>
      </div>
    </form>
  );
}

export default function Credentials() {
  const confirm = useConfirm();
  const cache = useQueryClient();
  const [params, setParams] = useSearchParams();
  const requestType = params.get("add") ?? "";
  const initialType = isCreatableCredential(requestType) ? requestType : null;
  const query = useQuery({ queryKey: INVENTORY_KEY, queryFn: api.listVaultCredentials });
  const [filter, setFilter] = useState("all");
  const [working, setWorking] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ id: number; message: string } | null>(null);
  const credentials = query.data ?? [];

  function formOpen(open: boolean) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (open) next.set("add", initialType ?? "github");
      else next.delete("add");
      return next;
    }, { replace: true });
  }

  async function remove(credential: VaultCredential) {
    if (working !== null || removalBlocker(credential)) return;
    setWorking(credential.id);
    setFeedback(null);
    try {
      const uses = credential.uses ?? [];
      if (!(await confirm({
        title: "Delete " + credential.alias + "?",
        description: uses.length ? "The projects and integrations listed below may lose access when you delete this credential." : "This deletes the encrypted credential from the vault.",
        body: uses.length > 0 ? <ul className="mt-2 max-h-44 overflow-y-auto wrap-anywhere text-sm">
          {uses.map((usage, index) => <li key={usage.kind + ":" + index}>{usage.name}</li>)}
        </ul> : undefined,
        confirmLabel: "Delete credential", destructive: true,
      }))) return;
      await api.deleteCredential(credential.id);
      await cache.invalidateQueries({ queryKey: ["credentials"] });
      notify.success(credential.alias + " deleted.");
    } catch (error) {
      setFeedback({ id: credential.id, message: error instanceof Error ? error.message : "Could not delete the credential." });
      void cache.invalidateQueries({ queryKey: INVENTORY_KEY });
    } finally { setWorking(null); }
  }

  async function toggleDefault(credential: VaultCredential) {
    if (working !== null) return;
    setWorking(credential.id);
    setFeedback(null);
    try {
      if (credential.isDefault) await api.clearDefaultCredential();
      else await api.setDefaultCredential(credential.id);
      await cache.invalidateQueries({ queryKey: ["credentials"] });
      notify.success(credential.isDefault ? "Default GitHub token cleared." : credential.alias + " is now the default GitHub token.");
    } catch (error) {
      setFeedback({ id: credential.id, message: error instanceof Error ? error.message : "Could not change the default token." });
    } finally { setWorking(null); }
  }

  return (
    <Dialog.Root open={initialType !== null} onOpenChange={formOpen}>
      <section className="card grid gap-4" aria-labelledby="vault-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="card-title mb-0!" id="vault-heading"><ShieldCheck size={14} />Saved credentials</h3>
          <div className="form-actions"><Dialog.Trigger asChild>
            <Button type="button" size="sm"><Plus size={13} /> Add credential</Button>
          </Dialog.Trigger></div>
        </div>
        <Hint>Saved secrets are encrypted. Usage includes projects that inherit the default GitHub token.</Hint>
        {query.error && <div className="form-actions"><Hint role="alert">{query.error.message}</Hint>
          <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>Retry</Button></div>}
        {query.isLoading ? <Hint role="status">Loading credentials…</Hint> : query.data && (
          credentials.length === 0 ? <Hint>No credentials saved yet.</Hint> : <>
            <Field label="Provider or purpose" htmlFor="vault-filter" className="max-w-xs">
              <AppSelect id="vault-filter" value={filter} onValueChange={setFilter} options={[{ value: "all", label: "All credentials" }, ...GROUPS]} />
            </Field>
            {GROUPS.filter(({ value }) => filter === "all" || filter === value).map(({ value, label }) => {
              const rows = credentials.filter((credential) => credential.type === value);
              if (rows.length === 0) return filter === value ? <Hint key={value}>No {label} credentials saved.</Hint> : null;
              return <section key={value} className="grid gap-2" aria-label={label + " credentials"}>
                <h4 className="text-sm font-semibold">{label}</h4>
                <ul className="grid gap-2">
                  {rows.map((credential) => {
                    const blocked = removalBlocker(credential);
                    const uses = credential.uses ?? [];
                    return (
                      <li key={credential.id} className="grid gap-2 rounded border border-border p-3 wrap-anywhere">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <strong className="mono text-sm">{credential.alias}</strong>
                          {credential.isDefault && credential.type === "github" && <Badge variant="outline">Default GitHub token</Badge>}
                        </div>
                        {credential.description && <Hint>{credential.description}</Hint>}
                        {credential.type === "github" && <Hint>Account {credential.username ?? "unknown"}</Hint>}
                        {credential.type === "webhook" && credential.headerName && <Hint>Header {credential.headerName}</Hint>}
                        <Hint>Added {formatShortDate(credential.createdAt)}</Hint>
                        {uses.length > 0 ? (
                          <ul className="text-xs text-[var(--dim)]" aria-label={"Usage for " + credential.alias}>
                            {uses.map((usage, index) => {
                              const href = credentialUsePath(usage);
                              return <li key={usage.kind + ":" + index}>{href ? <Link className="ext-link" to={href}>{usage.name}</Link> : "Webhook " + usage.name}</li>;
                            })}
                          </ul>
                        ) : <Hint>No usage found.</Hint>}
                        <div className="form-actions">
                          {credential.type === "github" && <Button type="button" size="sm" variant="outline" disabled={working !== null}
                            onClick={() => void toggleDefault(credential)} aria-label={(credential.isDefault ? "Clear default for " : "Make default ") + credential.alias}>
                            <Star size={13} />{credential.isDefault ? "Clear default" : "Make default"}
                          </Button>}
                          <Button type="button" size="sm" variant="outline" disabled={working !== null || !!blocked}
                            aria-label={"Delete " + credential.alias} onClick={() => void remove(credential)}>
                            <Trash2 size={13} /> Delete
                          </Button>
                        </div>
                        {blocked && <Hint>Disconnect or replace this credential in <Link className="ext-link" to={credentialUsePath(blocked) ?? ""}>{blocked.name}</Link> to delete it.</Hint>}
                        {feedback?.id === credential.id && <Hint role="alert" className="text-destructive">{feedback.message}</Hint>}
                      </li>
                    );
                  })}
                </ul>
              </section>;
            })}
          </>
        )}
        <Hint>Create Backblaze B2 credentials in <Link className="ext-link" to="/server/backups?backupTab=destinations">Backup destinations</Link>.</Hint>
      </section>
      {initialType && <Dialog.Portal>
        <Dialog.Overlay className="modal-backdrop">
          <Dialog.Content className="modal-panel" aria-describedby={undefined}>
            <div className="flex items-center justify-between gap-3">
              <Dialog.Title className="text-base font-semibold">Add credential</Dialog.Title>
              <Dialog.Close asChild><Button type="button" size="icon" variant="ghost" className="touch-icon" aria-label="Close credential form"><X size={16} /></Button></Dialog.Close>
            </div>
            <CredentialForm initialType={initialType} onSaved={() => {
              formOpen(false);
              setFilter("all");
              void cache.invalidateQueries({ queryKey: ["credentials"] });
              notify.success("Credential saved.");
            }} />
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>}
    </Dialog.Root>
  );
}
