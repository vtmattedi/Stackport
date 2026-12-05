import { useId, useRef, useState } from "react";
import { Download, Eye, EyeOff, KeyRound, Upload } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Hint } from "../../components/ui/text";
import { notify } from "../../lib/notify";

export function SecretInput({ id, value, onChange, autoComplete = "off", required }: {
  id: string; value: string; onChange: (value: string) => void; autoComplete?: string; required?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return <div className="flex items-center gap-1">
    <Input id={id} type={visible ? "text" : "password"} autoComplete={autoComplete} spellCheck={false}
      value={value} onChange={(event) => onChange(event.target.value)} required={required} />
    <Button type="button" size="icon" variant="ghost" aria-label={visible ? "Hide secret" : "Show secret"}
      aria-controls={id} aria-pressed={visible} onClick={() => setVisible(!visible)}>
      {visible ? <EyeOff size={16} /> : <Eye size={16} />}
    </Button>
  </div>;
}

export function BackupPassphrase({ value, onChange, repeat, label = "Archive passphrase" }: {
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
    <div className="grid items-start gap-3 sm:grid-cols-2">
      <Field label={label} htmlFor={id} hint={repeat ? "Use at least 12 characters." : undefined}>
        <SecretInput id={id} value={value} onChange={onChange} autoComplete={repeat ? "new-password" : "off"} />
      </Field>
      {repeat && <Field label="Repeat passphrase" htmlFor={`${id}-repeat`}>
        <SecretInput id={`${id}-repeat`} value={repeat.value} onChange={repeat.onChange} autoComplete="new-password" />
      </Field>}
    </div>
    <div className="flex flex-wrap gap-2">
      {repeat && <Button type="button" variant="outline" size="sm" onClick={() => fill(Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join(""))}><KeyRound size={14} />Generate passphrase</Button>}
      <Button type="button" variant="outline" size="sm" onClick={() => picker.current?.click()}><Upload size={14} />Load .spkey</Button>
      <Button type="button" variant="outline" size="sm" disabled={!value || (repeat !== undefined && value !== repeat.value)} onClick={download}><Download size={14} />Save .spkey</Button>
      <input ref={picker} type="file" accept=".spkey" hidden onChange={(event) => {
        const input = event.currentTarget;
        void read(input.files?.[0]).finally(() => { input.value = ""; });
      }} />
    </div>
    <Hint>A .spkey file opens archives made with its passphrase. Keep earlier keys for earlier archives, and store them securely away from the backups.</Hint>
  </div>;
}
