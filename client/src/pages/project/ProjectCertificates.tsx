import { useEffect, useState } from "react";
import { Lock } from "lucide-react";
import { api } from "../../api/client";
import type { CertificateConsumer, ProjectCertificate } from "../../api/types";
import { ExpandableCard } from "../../components/ExpandableCard";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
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
    <ExpandableCard icon={<Lock size={16} />} title="Project certificates">
      <div className={styles.ingressList}>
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
        <form onSubmit={(event) => {
          event.preventDefault();
          void apply(async () => {
            if (editing === null) await api.addProjectCertificate(projectId, hostname, consumers);
            else await api.updateProjectCertificate(projectId, editing, consumers);
            reset();
          });
        }}>
          <Hint>Use a hostname that reaches Stackport on port 80. The service reads the PEM files under the mount's current directory and owns the TLS reload.</Hint>
          <Input aria-label="Certificate hostname" placeholder="Certificate hostname" required value={hostname} disabled={editing !== null || busy}
            onChange={(event) => setHostname(event.target.value)} />
          {consumers.map((consumer, index) => (
            <div className="row-actions" key={index}>
              <Input aria-label="Compose service" placeholder="Compose service" required value={consumer.service} onChange={(event) => change(index, { service: event.target.value })} />
              <Input aria-label="Certificate mount path" placeholder="Mount path" required value={consumer.target} onChange={(event) => change(index, { target: event.target.value })} />
              <Input aria-label="Reader group ID" type="number" min={0} max={2147483647} required value={Number.isFinite(consumer.gid) ? consumer.gid : ""}
                onChange={(event) => change(index, { gid: event.target.valueAsNumber })} />
              {consumers.length > 1 && <Button type="button" variant="ghost" onClick={() => setConsumers((current) => current.filter((_, row) => row !== index))}>Remove consumer</Button>}
            </div>
          ))}
          <div className="row-actions">
            <Button type="button" variant="ghost" disabled={busy || consumers.length >= 32} onClick={() => setConsumers((current) => [...current, newConsumer()])}>Add consumer</Button>
            <Button type="submit" disabled={busy}>{editing === null ? "Request certificate" : "Save consumers"}</Button>
            {editing !== null && <Button type="button" variant="ghost" onClick={reset}>Cancel</Button>}
          </div>
        </form>
        {error && <div className={styles.inlineError}>{error}</div>}
      </div>
    </ExpandableCard>
  );
}
