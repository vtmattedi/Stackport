import { useEffect, useState } from "react";
import { useUnsavedChanges } from "../../components/UnsavedChanges";
import { AlertCircle, Container, Loader, Save } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { HardeningDefaults } from "../../api/types";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Hint, Prose } from "../../components/ui/text";
import { NumberInput } from "../../components/NumberInput";
import { notify } from "../../lib/notify";

/** The memory and process limits every service gets when its Compose file sets none. */
export default function HardeningSection() {
  const [saved, setSaved] = useState<HardeningDefaults | null>(null);
  const [draft, setDraft] = useState<HardeningDefaults | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.getHardeningDefaults()
      .then((values) => { setSaved(values); setDraft(values); })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Failed to load the defaults"));
  }, []);

  const dirty = !!draft && !!saved && (draft.pidsLimit !== saved.pidsLimit || draft.memoryMb !== saved.memoryMb);
  useUnsavedChanges(dirty);

  async function save() {
    if (!draft || saving) return;
    setSaving(true);
    try {
      const next = await api.updateHardeningDefaults(draft);
      setSaved(next);
      setDraft(next);
      notify.success("Saved. Projects pick the new limits up on their next deploy.");
    } catch (err) {
      notify.error(err, "Could not save the defaults");
    } finally {
      setSaving(false);
    }
  }

  if (error) return <Alert variant="destructive"><AlertCircle size={14} /><AlertDescription>{error}</AlertDescription></Alert>;
  if (!draft || !saved) return <Loader size={14} className="spin" />;

  return (
    <section className="card" aria-labelledby="container-defaults-heading">
      <h3 className="card-title" id="container-defaults-heading"><Container size={13} />Container defaults</h3>
      <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); if (dirty) void save(); }}>
        <Prose>
          New projects start with Compose policy enforcement, managed volumes, and hardened defaults enabled.
          These limits apply on the next deployment of each project that uses hardened defaults. Explicit limits in a service's Compose file take precedence.
        </Prose>
        <div className="form-fields max-w-xl">
          <Field label="Memory per service" htmlFor="hardening-memory">
            <NumberInput id="hardening-memory" min={0} max={16_777_216} suffix="MB" disabled={saving} value={draft.memoryMb}
              onValueChange={(value) => setDraft({ ...draft, memoryMb: value ?? 0 })} />
          </Field>
          <Field label="Processes per service" htmlFor="hardening-pids">
            <NumberInput id="hardening-pids" min={0} max={4_194_304} disabled={saving} value={draft.pidsLimit}
              onValueChange={(value) => setDraft({ ...draft, pidsLimit: value ?? 0 })} />
          </Field>
        </div>
        <Hint>Set a value to 0 to have no default for it.</Hint>
        <div className="form-actions">
          <Button type="submit" size="sm" disabled={!dirty || saving}>
            {saving ? <Loader size={14} className="spin" /> : <Save size={14} />} Save container defaults
          </Button>
        </div>
      </form>
    </section>
  );
}
