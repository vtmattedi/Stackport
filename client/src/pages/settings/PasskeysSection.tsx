import { useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { browserSupportsWebAuthn, startRegistration } from "@simplewebauthn/browser";
import { KeyRound } from "lucide-react";
import { Dialog } from "radix-ui";
import { api, ApiError } from "../../api/client";
import type { PasskeyInfo } from "../../api/types";
import { TimeAgo } from "../../components/TimeAgo";
import { Button } from "../../components/ui/button";
import { Stack } from "../../components/ui/stack";
import { notify } from "../../lib/notify";
import { cn } from "../../lib/utils";
import styles from "../Settings.module.scss";

type PasskeyAction = { kind: "add" } | { kind: "rename" | "revoke"; passkey: PasskeyInfo };
const actionLabel = { add: "Add passkey", rename: "Rename passkey", revoke: "Revoke passkey" };

export default function PasskeysSection() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["account-passkeys"], queryFn: api.listPasskeys });
  const [action, setAction] = useState<PasskeyAction | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const canRegister = browserSupportsWebAuthn() && data?.scope?.origin === window.location.origin;

  function openAction(next: PasskeyAction, button: HTMLButtonElement) {
    opener.current = button;
    setAction(next);
  }

  function restoreFocus() {
    if (opener.current?.isConnected && !opener.current.disabled) opener.current.focus();
    else if (addButton.current && !addButton.current.disabled) addButton.current.focus();
    else heading.current?.focus();
  }

  return (
    <section className="card" aria-labelledby="passkeys-heading">
      <Stack gap={4}>
        <div className={styles.passwordRow}>
          <div>
            <h2 id="passkeys-heading" className="card-title" ref={heading} tabIndex={-1}><KeyRound size={14} />Passkeys</h2>
            <span className="muted-text">Sign in with your device or a security key. Your password remains available.</span>
          </div>
          <Button ref={addButton} type="button" variant="outline" size="sm" disabled={!canRegister}
            onClick={(e) => openAction({ kind: "add" }, e.currentTarget)}>
            Add passkey
          </Button>
        </div>
        {isPending && <p className="muted-text" role="status">Loading passkeys…</p>}
        {error && <p className="alert alert-error" role="alert">{error.message}</p>}
        {data && !canRegister && (
          <p className="muted-text">
            {!data.scope ? "Set up an HTTPS Stackport address to add passkeys."
              : data.scope.origin !== window.location.origin ? `Open ${data.scope.origin} to add passkeys.`
                : "This browser cannot create passkeys here."}
          </p>
        )}
        {data && (data.passkeys.length === 0 ? <p className="muted-text">No passkeys registered.</p> : (
          <ul className="grid gap-3">
            {data.passkeys.map((passkey) => (
              <li key={passkey.id} className={styles.passwordRow}>
                <div className="wrap-anywhere">
                  <strong>{passkey.name}</strong>
                  <div className="muted-text">
                    {passkey.rpId} · Added <TimeAgo ts={passkey.createdAt} /> · Last used <TimeAgo ts={passkey.lastUsedAt} fallback="never" />
                  </div>
                </div>
                <div className="form-actions">
                  <Button type="button" variant="outline" size="sm" aria-label={`Rename ${passkey.name}`}
                    onClick={(e) => openAction({ kind: "rename", passkey }, e.currentTarget)}>Rename</Button>
                  <Button type="button" variant="outline" size="sm" aria-label={`Revoke ${passkey.name}`}
                    onClick={(e) => openAction({ kind: "revoke", passkey }, e.currentTarget)}>Revoke</Button>
                </div>
              </li>
            ))}
          </ul>
        ))}
      </Stack>
      {action && <PasskeyDialog action={action} restoreFocus={restoreFocus} onClose={() => setAction(null)}
        onSaved={async () => { await refetch(); setAction(null); }} />}
    </section>
  );
}

function PasskeyDialog({ action, onClose, onSaved, restoreFocus }: {
  action: PasskeyAction;
  onClose: () => void;
  onSaved: () => Promise<void>;
  restoreFocus: () => void;
}) {
  const [name, setName] = useState(action.kind === "rename" ? action.passkey.name : "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const label = actionLabel[action.kind];

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    setPassword("");
    try {
      if (action.kind === "add") {
        const optionsJSON = await api.passkeyRegistrationOptions(name, password);
        const response = await startRegistration({ optionsJSON });
        await api.verifyPasskeyRegistration(optionsJSON.challenge, response);
        notify.success("Passkey added.");
      } else if (action.kind === "rename") {
        await api.renamePasskey(action.passkey.id, name, password);
        notify.success("Passkey renamed.");
      } else {
        await api.revokePasskey(action.passkey.id, password);
        notify.success("Passkey revoked.");
      }
      await onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The passkey request did not complete. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-backdrop">
          <Dialog.Content asChild onCloseAutoFocus={(e) => { e.preventDefault(); restoreFocus(); }}>
            <form className={cn("modal-panel", styles.passwordModal, styles.settingsForm)} onSubmit={(e) => void submit(e)}>
              <div className={styles.modalHeader}>
                <div>
                  <Dialog.Title>{label}</Dialog.Title>
                  <Dialog.Description>{action.kind === "revoke"
                    ? `“${action.passkey.name}” will no longer be able to sign in.`
                    : "Confirm your current administrator password."}</Dialog.Description>
                </div>
              </div>
              {error && <p className="alert alert-error" role="alert">{error}</p>}
              {action.kind !== "revoke" && (
                <div className="field">
                  <label htmlFor="passkey-name">Passkey name</label>
                  <input id="passkey-name" type="text" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} disabled={busy} />
                </div>
              )}
              <div className="field">
                <label htmlFor="passkey-password">Current password</label>
                <input id="passkey-password" type="password" autoComplete="current-password" value={password}
                  onChange={(e) => setPassword(e.target.value)} required disabled={busy} />
              </div>
              <div className={styles.modalActions}>
                <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={busy}>Cancel</Button>
                <Button type="submit" size="sm" variant={action.kind === "revoke" ? "destructive" : "default"}
                  disabled={busy || !password || (action.kind !== "revoke" && !name.trim())}>
                  {busy ? "Working…" : label}
                </Button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
