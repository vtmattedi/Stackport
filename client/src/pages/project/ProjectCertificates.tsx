import { useEffect, useState } from "react";
import { Lock } from "lucide-react";
import { api } from "../../api/client";
import type { CertificateConsumer, ProjectCertificate } from "../../api/types";
import { ExpandableCard } from "../../components/ExpandableCard";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Field } from "../../components/ui/field";
import { NumberInput } from "../../components/NumberInput";
import { Stack } from "../../components/ui/stack";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Hint } from "../../components/ui/text";
import { useConfirm } from "../../components/ConfirmDialog";
import styles from "../ProjectDetails.module.scss";

const newConsumer = (): CertificateConsumer => ({ service: "", target: "/run/tls/project", gid: 0 });

export function ProjectCertificates({ projectId }: { projectId: number }) {
  const [bindings, setBindings] = useState<ProjectCertificate[]>([]);
  const [suggestions, setSuggestions] = useState<{ hostname: string; consumers: CertificateConsumer[] }[]>([]);
  const [hostname, setHostname] = useState("");
  const [consumers, setConsumers] = useState<CertificateConsumer[]>([newConsumer()]);
  const [editing, setEditing] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();

  useEffect(() => {
    let mounted = true;
    const refresh = () => void Promise.all([api.listProjectCertificates(projectId), api.listCertificateSuggestions(projectId)]).then(([items, restored]) => {
      if (mounted) { setBindings(items); setSuggestions(restored); }
    }).catch((err: Error) => {
      if (mounted) setError(err.message);
    });
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => { mounted = false; window.clearInterval(timer); };
  }, [projectId]);

  function reset() {
    setEditing(null);
    setHostname("");
    setConsumers([newConsumer()]);
  }

  async function apply(operation: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await operation();
      const [items, restored] = await Promise.all([api.listProjectCertificates(projectId), api.listCertificateSuggestions(projectId)]);
      setBindings(items);
      setSuggestions(restored);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function change(index: number, fields: Partial<CertificateConsumer>) {
    setConsumers((current) => current.map((consumer, row) => row === index ? { ...consumer, ...fields } : consumer));
  }

  async function remove(binding: ProjectCertificate) {
    if (await confirm({
      title: `Remove certificate for ${binding.hostname}?`,
      description: "Recreate the affected services to detach the managed certificate mount.",
      confirmLabel: "Remove certificate",
      destructive: true,
    })) await apply(() => api.removeProjectCertificate(projectId, binding.id));
  }

  return (
    <ExpandableCard icon={<Lock size={16} />} title="Project certificates" defaultOpen
      summary={suggestions.length > 0 ? `${suggestions.length} restored to review` : `${bindings.length} managed`}>
      <div className={styles.ingressList}>
        <Hint>Mount Stackport-managed certificates into services that terminate TLS, such as a mail server.</Hint>
        {suggestions.map((suggestion) => (
          <div className={styles.ingressRow} key={suggestion.hostname}>
            <Hint>Restored certificate suggestion for {suggestion.hostname}. Review before deploying this project.</Hint>
            <div className="row-actions">
              <Button type="button" variant="outline" size="xs" disabled={busy} onClick={() => {
                setEditing(null);
                setHostname(suggestion.hostname);
                setConsumers(suggestion.consumers);
              }}>Review</Button>
              <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => void apply(() =>
                api.dismissCertificateSuggestion(projectId, suggestion.hostname))}>Dismiss</Button>
            </div>
          </div>
        ))}
        {bindings.map((binding) => (
          <div className={styles.ingressRow} key={binding.id}>
            <div className={styles.ingressRowHead}>
              <strong>{binding.hostname}</strong>
              <span>{binding.removing ? "Waiting for mount cleanup" : binding.published ? (binding.mounted ? "Mounted" : "Published · redeploy to mount") : binding.issued ? "Delivery pending" : "Issuance pending"}</span>
              {binding.expiresAt && <span>Expires {new Date(binding.expiresAt).toLocaleDateString()}</span>}
            </div>
            {binding.consumers.map((consumer) => <Hint key={`${consumer.service}:${consumer.target}`}>{consumer.service} · {consumer.target} · GID {consumer.gid}</Hint>)}
            {(binding.issueError || binding.deliveryError) && <div className={styles.inlineError}>{binding.issueError || binding.deliveryError}</div>}
            <div className="row-actions">
              {!binding.removing && <Button type="button" variant="outline" size="xs" disabled={busy} onClick={() => {
                setEditing(binding.id);
                setHostname(binding.hostname);
                setConsumers(binding.consumers);
              }}>Edit consumers</Button>}
              <Button type="button" variant="outline" size="xs" disabled={busy} onClick={() => void apply(() => api.retryProjectCertificate(projectId, binding.id))}>Retry</Button>
              {!binding.removing && <Button type="button" variant="outline" size="xs" disabled={busy} onClick={() => void remove(binding)}>Remove</Button>}
            </div>
          </div>
        ))}
        <form className="rounded-md border border-[var(--border)] p-4" onSubmit={(event) => {
          event.preventDefault();
          void apply(async () => {
            if (editing === null) await api.addProjectCertificate(projectId, hostname, consumers);
            else await api.updateProjectCertificate(projectId, editing, consumers);
            reset();
          });
        }}>
          <Stack gap={4}>
            <Field label="Certificate hostname" htmlFor="project-certificate-hostname" hint="Use a hostname that reaches Stackport on port 80.">
              <Input id="project-certificate-hostname" placeholder="mail.example.com" required value={hostname} disabled={editing !== null || busy}
                onChange={(event) => setHostname(event.target.value)} />
            </Field>
            <Stack gap={3}>
              {consumers.map((consumer, index) => (
                <div className="grid items-end gap-3 rounded-md border border-[var(--border)] p-3 sm:grid-cols-[1fr_1.6fr_7rem]" key={index}>
                  <Field label="Compose service" htmlFor={`certificate-service-${index}`} className="min-w-0">
                    <Input id={`certificate-service-${index}`} placeholder="mail" required disabled={busy} value={consumer.service} onChange={(event) => change(index, { service: event.target.value })} />
                  </Field>
                  <Field label="Mount path" htmlFor={`certificate-target-${index}`}>
                    <Input id={`certificate-target-${index}`} required disabled={busy} value={consumer.target} onChange={(event) => change(index, { target: event.target.value })} />
                  </Field>
                  <Field label="Reader group ID" htmlFor={`certificate-gid-${index}`}>
                    <NumberInput id={`certificate-gid-${index}`} min={0} max={2147483647} disabled={busy} value={Number.isFinite(consumer.gid) ? consumer.gid : null}
                      onValueChange={(gid) => change(index, { gid: gid ?? NaN })} />
                  </Field>
                  {consumers.length > 1 && <div className="sm:col-span-3"><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConsumers((current) => current.filter((_, row) => row !== index))}>Remove consumer</Button></div>}
                </div>
              ))}
              <Hint>Each service reads the PEM files from the mount's current directory and reloads its own TLS configuration.</Hint>
            </Stack>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy || consumers.some((consumer) => !Number.isFinite(consumer.gid))}>{editing === null ? "Request certificate" : "Save consumers"}</Button>
              <Button type="button" variant="outline" disabled={busy || consumers.length >= 32} onClick={() => setConsumers((current) => [...current, newConsumer()])}>Add consumer</Button>
              {editing !== null && <Button type="button" variant="ghost" disabled={busy} onClick={reset}>Cancel</Button>}
            </div>
          </Stack>
        </form>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      </div>
    </ExpandableCard>
  );
}
