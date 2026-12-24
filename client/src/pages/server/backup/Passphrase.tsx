import { useId, useRef, useState } from "react";
import { Download, KeyRound, Loader, Upload } from "lucide-react";
import { api } from "../../../api/client";
import { useConfirm } from "../../../components/ConfirmDialog";
import { SecretInput } from "../../../components/SecretInput";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Panel } from "../../../components/ui/panel";
import { Hint } from "../../../components/ui/text";
import { notify } from "../../../lib/notify";
import styles from "./Backups.module.scss";

export const passphraseReady = (value: string, repeat: string) => value.length >= 12 && value.length <= 1024 && value === repeat;

export function PassphraseFields({ value, onChange, repeat, label = "Passphrase" }: {
  value: string; onChange: (value: string) => void; label?: string;
  repeat?: { value: string; onChange: (value: string) => void };
}) {
  const id = useId();
  const picker = useRef<HTMLInputElement>(null);
  function fill(secret: string) {
    onChange(secret);
    repeat?.onChange(secret);
  }
  async function read(file: File | undefined) {
    if (!file) return;
    try {
      if (file.size > 16_384) throw new Error("Choose a Stackport .spkey file.");
      const secret = (await file.text()).replace(/\r?\n$/, "");
      if (!secret || /[\r\n\0]/.test(secret) || (repeat && secret.length > 1024)) throw new Error("The .spkey file must contain one passphrase.");
      fill(secret);
    } catch (error) { notify.error(error, "Could not load the passphrase"); }
  }
  function download() {
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob([value, "\n"], { type: "text/plain" }));
    link.href = url;
    link.download = "stackport-backup.spkey";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <div className="grid w-full gap-2">
    <div className={repeat ? "grid gap-4" : "max-w-md"}>
      <Field label={label} htmlFor={id} hint={repeat ? "At least 12 characters." : undefined}>
        <SecretInput id={id} value={value} onChange={onChange} autoComplete={repeat ? "new-password" : "off"} />
      </Field>
      {repeat && <Field label="Repeat passphrase" htmlFor={`${id}-repeat`}>
        <SecretInput id={`${id}-repeat`} value={repeat.value} onChange={repeat.onChange} autoComplete="new-password" />
      </Field>}
    </div>
    <div className="flex flex-wrap gap-2">
      {repeat && <Button type="button" variant="outline" onClick={() => fill(Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join(""))}><KeyRound size={14} />Make one up</Button>}
      <Button type="button" variant="outline" onClick={() => picker.current?.click()}><Upload size={14} />Load key file</Button>
      {repeat && <Button type="button" variant="outline" disabled={value.length < 12 || value !== repeat.value} onClick={download}>
        <Download size={14} />Download key file
      </Button>}
      <input ref={picker} type="file" accept=".spkey" hidden onChange={(event) => {
        const input = event.currentTarget;
        void read(input.files?.[0]).finally(() => { input.value = ""; });
      }} />
    </div>
    <Hint>{repeat
      ? "Download the key file and keep it away from this server. Without the passphrase nobody can open the backup, and older backups need the one they were made with."
      : "The one this backup was made with, or its .spkey file."}</Hint>
  </div>;
}

/** The saved passphrase that schedules lock their archives with. */
export function PassphrasePanel({ open, onClose, configured, reload }: { open: boolean; onClose: () => void; configured: boolean; reload: () => Promise<unknown> }) {
  const [passphrase, setPassphrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [saving, setSaving] = useState(false);
  const confirm = useConfirm();
  async function save() {
    if (configured && !(await confirm({ title: "Replace the backup passphrase?", description: "Backups made so far still open only with the old one, so keep it or its key file.", confirmLabel: "Replace passphrase", destructive: true }))) return;
    setSaving(true);
    try {
      await api.updateBackupSchedule({ passphrase });
      setPassphrase("");
      setRepeat("");
      await reload();
      notify.success("Passphrase saved.");
      onClose();
    } catch (error) { notify.error(error, "The passphrase was not saved"); }
    finally { setSaving(false); }
  }
  return (
    <Panel open={open} onOpenChange={(next) => { if (!next) onClose(); }} title={configured ? "Replace the passphrase" : "Set a passphrase"} description="Every backup is encrypted with it. Stackport keeps it, encrypted, so schedules can run."
      footer={<div className={styles.footer}><Button type="button" disabled={saving || !passphraseReady(passphrase, repeat)} onClick={() => void save()}>{saving && <Loader size={14} className="spin" />}Save passphrase</Button></div>}>
      <PassphraseFields value={passphrase} onChange={setPassphrase} repeat={{ value: repeat, onChange: setRepeat }} />
    </Panel>
  );
}
