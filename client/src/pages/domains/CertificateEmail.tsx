import { useState, type FormEvent } from "react";
import { Loader } from "lucide-react";
import { api } from "../../api/client";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Panel } from "../../components/ui/panel";
import { useSystemActions } from "../../context/SystemContext";
import { notify } from "../../lib/notify";

/** The address certificates are requested with. */
export function CertificateEmailPanel({ email, onClose }: { email: string; onClose: () => void }) {
  const { refreshSystem } = useSystemActions();
  const [draft, setDraft] = useState(email);
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const saved = await api.updateCertbotEmail(draft);
      refreshSystem();
      notify.success(saved.emailConfigured ? "Certificate email saved." : "Certificate email cleared.");
      onClose();
    } catch (error) {
      notify.error(error, "The certificate email could not be saved");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Certificate email"
      description="Let's Encrypt needs an address to issue certificates. Without one, hostnames stay on plain HTTP."
      footer={<><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" form="certificate-email-form" disabled={busy || draft.trim() === email}>{busy && <Loader size={14} className="spin" />}Save</Button></>}>
      <form id="certificate-email-form" onSubmit={(event) => void save(event)}>
        <Field label="Email" htmlFor="certbot-email">
          <Input id="certbot-email" type="email" autoComplete="email" value={draft} placeholder="admin@example.com" onChange={(event) => setDraft(event.target.value)} />
        </Field>
      </form>
    </Panel>
  );
}
