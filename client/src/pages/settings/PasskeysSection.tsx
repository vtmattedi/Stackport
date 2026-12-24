import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { browserSupportsWebAuthn, startRegistration } from "@simplewebauthn/browser";
import { Fingerprint, Loader, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { PasskeyInfo } from "../../api/types";
import { SecretInput } from "../../components/SecretInput";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem } from "../../components/ui/menu";
import { Panel } from "../../components/ui/panel";
import { formatShortDate, formatTimeAgo } from "../../lib/format";
import { notify } from "../../lib/notify";
import { Group } from "./parts";
import parts from "./parts.module.scss";

type PasskeyAction = { kind: "add" } | { kind: "rename" | "revoke"; passkey: PasskeyInfo };
const LABEL = { add: "Add a passkey", rename: "Rename passkey", revoke: "Remove passkey" };

export default function PasskeysSection() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["account-passkeys"], queryFn: api.listPasskeys });
  const [action, setAction] = useState<PasskeyAction | null>(null);
  const canAdd = browserSupportsWebAuthn() && data?.scope?.origin === window.location.origin;
  const why = !data || canAdd ? undefined : !data.scope ? "Passkeys need Stackport to have an HTTPS address."
    : data.scope.origin !== window.location.origin ? `Open ${data.scope.origin} to add one.` : "This browser cannot make passkeys.";

  return (
    <Group id="passkeys" views={["passkeys"]} title="Passkeys" description={why ?? "Sign in with your fingerprint, face or a security key."}
      actions={<Button type="button" variant="outline" disabled={!canAdd} onClick={() => setAction({ kind: "add" })}><Fingerprint size={15} />Add a passkey</Button>}>
      <ul className={parts.list}>
        {isPending ? <li className={parts.empty}>Loading…</li> : error ? <li className={parts.empty} role="alert">{error.message}</li> : data.passkeys.length === 0 ? <li className={parts.empty}>No passkeys yet.</li>
          : data.passkeys.map((passkey) => (
            <li key={passkey.id} className={parts.row}>
              <span>{passkey.name}</span>
              <span>{passkey.lastUsedAt ? `Used ${formatTimeAgo(passkey.lastUsedAt)}` : "Never used"}<small>Added {formatShortDate(passkey.createdAt)}, for {passkey.rpId}</small></span>
              <span className={parts.tools}><Menu label={`Actions for ${passkey.name}`} trigger={<Button type="button" variant="ghost" size="icon" aria-label={`Actions for ${passkey.name}`}><MoreHorizontal size={17} /></Button>}>
                <MenuItem onSelect={() => setAction({ kind: "rename", passkey })}><Pencil size={15} />Rename</MenuItem>
                <MenuItem danger onSelect={() => setAction({ kind: "revoke", passkey })}><Trash2 size={15} />Remove</MenuItem>
              </Menu></span>
            </li>
          ))}
      </ul>
      {action && <PasskeyPanel action={action} onClose={() => setAction(null)} onSaved={async () => { await refetch(); setAction(null); }} />}
    </Group>
  );
}

function PasskeyPanel({ action, onClose, onSaved }: { action: PasskeyAction; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(action.kind === "add" ? "" : action.passkey.name);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (action.kind === "add") {
        const optionsJSON = await api.passkeyRegistrationOptions(name, password);
        await api.verifyPasskeyRegistration(optionsJSON.challenge, await startRegistration({ optionsJSON }));
        notify.success("Passkey added.");
      } else if (action.kind === "rename") {
        await api.renamePasskey(action.passkey.id, name, password);
        notify.success("Passkey renamed.");
      } else {
        await api.revokePasskey(action.passkey.id, password);
        notify.success("Passkey removed.");
      }
      await onSaved();
    } catch (failure) {
      setPassword("");
      setError(failure instanceof ApiError ? failure.message : "The device did not finish. Try again.");
      setBusy(false);
    }
  }
  return (
    <Panel open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={LABEL[action.kind]}
      description={action.kind === "add" ? "Your device asks for your fingerprint, face or PIN next." : action.kind === "revoke" ? `${action.passkey.name} can no longer sign in after this.` : undefined}
      footer={<div className={parts.footer}><Button type="submit" form="passkey-form" variant={action.kind === "revoke" ? "destructive" : "default"} disabled={busy || !password || !name.trim()}>{busy && <Loader size={14} className="spin" />}{LABEL[action.kind]}</Button></div>}>
      <form id="passkey-form" className={parts.form} onSubmit={(event) => void submit(event)}>
        {action.kind !== "revoke" && <Field label="Name" htmlFor="passkey-name"><Input id="passkey-name" value={name} maxLength={80} placeholder="My phone" disabled={busy} onChange={(event) => setName(event.target.value)} /></Field>}
        <Field label="Your password" htmlFor="passkey-password" error={error || undefined}><SecretInput id="passkey-password" value={password} onChange={setPassword} autoComplete="current-password" disabled={busy} /></Field>
      </form>
    </Panel>
  );
}
