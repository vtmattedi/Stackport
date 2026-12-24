import { useState } from "react";
import { Loader } from "lucide-react";
import { api } from "../../api/client";
import { SecretInput } from "../../components/SecretInput";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Panel } from "../../components/ui/panel";
import { notify } from "../../lib/notify";
import parts from "./parts.module.scss";

export function ChangePasswordPanel({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const short = next !== "" && next.length < 8;
  const differs = repeat !== "" && repeat !== next;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      await api.changePassword(current, next);
      notify.success("Password changed.");
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The password was not changed.");
      setSaving(false);
    }
  }
  return (
    <Panel open onOpenChange={(open) => { if (!open && !saving) onClose(); }} title="Change password"
      footer={<div className={parts.footer}><Button type="submit" form="password-form" disabled={saving || !current || next.length < 8 || next !== repeat}>{saving && <Loader size={14} className="spin" />}Change password</Button></div>}>
      <form id="password-form" className={parts.form} onSubmit={(event) => void save(event)}>
        <Field label="Current password" htmlFor="current-password" error={error || undefined}><SecretInput id="current-password" value={current} onChange={setCurrent} autoComplete="current-password" /></Field>
        <Field label="New password" htmlFor="new-password" hint="At least 8 characters." error={short ? "At least 8 characters." : undefined}><SecretInput id="new-password" value={next} onChange={setNext} autoComplete="new-password" /></Field>
        <Field label="New password again" htmlFor="repeat-password" error={differs ? "This is not the same password." : undefined}><SecretInput id="repeat-password" value={repeat} onChange={setRepeat} autoComplete="new-password" /></Field>
      </form>
    </Panel>
  );
}
