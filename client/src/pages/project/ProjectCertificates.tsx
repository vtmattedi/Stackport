import { useEffect, useState, type FormEvent } from "react";
import { Ellipsis, Loader, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { api } from "../../api/client";
import type { CertificateConsumer, ProjectCertificate } from "../../api/types";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Field } from "../../components/ui/field";
import { NumberInput } from "../../components/NumberInput";
import { Menu, MenuItem } from "../../components/ui/menu";
import { Panel } from "../../components/ui/panel";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { useConfirm } from "../../components/ConfirmDialog";
import { formatShortDateTime } from "../../lib/format";
import styles from "./Ingress.module.scss";

/** Where a certificate stands, from asked for to in use. */
function certificateState(binding: ProjectCertificate): { text: string; tone: "ok" | "warn" | "bad" | "idle" } {
  if (binding.issueError || binding.deliveryError) return { text: "Needs attention", tone: "bad" };
  if (binding.removing) return { text: "Being removed", tone: "idle" };
  if (binding.published) return binding.mounted ? { text: "In use", tone: "ok" } : { text: "Ready, deploy to use it", tone: "warn" };
  return { text: binding.issued ? "Being delivered" : "Being issued", tone: "idle" };
}

const newConsumer = (): CertificateConsumer => ({ service: "", target: "/run/tls/project", gid: 0 });

/** Certificates handed to a container that does its own TLS, such as a mail server. */
export function ProjectCertificates({ projectId }: { projectId: number }) {
  const [bindings, setBindings] = useState<ProjectCertificate[]>([]);
  const [suggestions, setSuggestions] = useState<{ hostname: string; consumers: CertificateConsumer[] }[]>([]);
  const [hostname, setHostname] = useState("");
  const [consumers, setConsumers] = useState<CertificateConsumer[]>([newConsumer()]);
  /** The certificate in the panel, or "new"; null while the panel is closed. */
  const [editing, setEditing] = useState<number | "new" | null>(null);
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

  function open(which: number | "new", name = "", services = [newConsumer()]) {
    setHostname(name);
    setConsumers(services);
    setError("");
    setEditing(which);
  }

  async function apply(operation: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError("");
    try {
      await operation();
      const [items, restored] = await Promise.all([api.listProjectCertificates(projectId), api.listCertificateSuggestions(projectId)]);
      setBindings(items);
      setSuggestions(restored);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function change(index: number, fields: Partial<CertificateConsumer>) {
    setConsumers((current) => current.map((consumer, row) => row === index ? { ...consumer, ...fields } : consumer));
  }

  async function remove(binding: ProjectCertificate) {
    if (await confirm({
      title: `Remove the certificate for ${binding.hostname}?`,
      description: "The containers keep the copy they have until the next deploy.",
      confirmLabel: "Remove certificate",
      destructive: true,
    })) await apply(() => api.removeProjectCertificate(projectId, binding.id));
  }

  const valid = !!hostname.trim() && consumers.every((consumer) => consumer.service.trim() && consumer.target.trim() && Number.isFinite(consumer.gid));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!valid || busy) return;
    if (await apply(() => (typeof editing === "number" ? api.updateProjectCertificate(projectId, editing, consumers) : api.addProjectCertificate(projectId, hostname, consumers)))) setEditing(null);
  }

  return (
    <section className={styles.card} aria-labelledby="own-certificates-heading">
      <header>
        <div><h2 id="own-certificates-heading">Certificates for a container</h2></div>
        <span className={styles.tools}><Button type="button" variant="outline" onClick={() => open("new")}><Plus size={14} />Add a certificate</Button></span>
      </header>
      {bindings.length + suggestions.length === 0 ? <p className={styles.empty}>None. A website does not need one here. Use it for a service that does its own TLS, such as a mail server.</p> : <ul>
        {suggestions.map((suggestion) => (
          <li key={suggestion.hostname} className={styles.row}>
            <span className={styles.name}><span className="mono">{suggestion.hostname}</span></span>
            <span className={styles.fact}>Came with the backup<small>Look it over before you deploy</small></span>
            <span className="flex gap-2">
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => open("new", suggestion.hostname, suggestion.consumers)}>Review</Button>
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void apply(() => api.dismissCertificateSuggestion(projectId, suggestion.hostname))}>Dismiss</Button>
            </span>
          </li>
        ))}
        {bindings.map((binding) => {
          const state = certificateState(binding);
          return (
            <li key={binding.id} className={styles.row}>
              <span className={styles.name}><span className="mono">{binding.hostname}</span></span>
              <span className={styles.fact}>{binding.consumers.map((consumer) => <span key={`${consumer.service}:${consumer.target}`} className="block">{consumer.service} <small className="mono">{consumer.target}</small></span>)}</span>
              <span className={styles.fact}><span data-tone={state.tone}>{state.text}</span>{binding.expiresAt && <small>Until {formatShortDateTime(binding.expiresAt)}</small>}</span>
              <span className={styles.menu}><Menu label={`Actions for ${binding.hostname}`} trigger={<Button type="button" variant="ghost" size="icon" disabled={busy} aria-label={`Actions for ${binding.hostname}`}><Ellipsis size={16} /></Button>}>
                {!binding.removing && <MenuItem onSelect={() => open(binding.id, binding.hostname, binding.consumers)}><Pencil />Change who uses it</MenuItem>}
                <MenuItem onSelect={() => void apply(() => api.retryProjectCertificate(projectId, binding.id))}><RefreshCw />Try again</MenuItem>
                {!binding.removing && <MenuItem danger onSelect={() => void remove(binding)}><Trash2 />Remove</MenuItem>}
              </Menu></span>
              {(binding.issueError || binding.deliveryError) && <p className={styles.output} role="alert">{binding.issueError || binding.deliveryError}</p>}
            </li>
          );
        })}
      </ul>}
      {error && editing === null && <p className={styles.notice} role="alert">{error}</p>}
      <Panel open={editing !== null} onOpenChange={(next) => { if (!next && !busy) setEditing(null); }} title={editing === "new" ? "Add a certificate" : hostname}
        description="Stackport keeps it renewed and places the files inside the container. The service reloads them itself."
        footer={<><Button type="button" variant="outline" disabled={busy} onClick={() => setEditing(null)}>Cancel</Button><Button type="submit" form="certificate-form" disabled={busy || !valid}>{busy && <Loader size={14} className="spin" />}{editing === "new" ? "Request it" : "Save"}</Button></>}>
        <form id="certificate-form" className="grid gap-5" onSubmit={(event) => void save(event)}>
          <Field label="Hostname" htmlFor="project-certificate-hostname" hint="It has to reach this server on port 80.">
            <Input id="project-certificate-hostname" placeholder="mail.example.com" required value={hostname} disabled={editing !== "new" || busy} onChange={(event) => setHostname(event.target.value)} />
          </Field>
          {consumers.map((consumer, index) => (
            <div className={styles.consumer} key={index}>
              <Field label="Compose service" htmlFor={`certificate-service-${index}`}>
                <Input id={`certificate-service-${index}`} placeholder="mail" required disabled={busy} value={consumer.service} onChange={(event) => change(index, { service: event.target.value })} />
              </Field>
              <Field label="Group ID" htmlFor={`certificate-gid-${index}`}>
                <NumberInput id={`certificate-gid-${index}`} min={0} max={2147483647} disabled={busy} value={Number.isFinite(consumer.gid) ? consumer.gid : null} onValueChange={(gid) => change(index, { gid: gid ?? NaN })} />
              </Field>
              <Field label="Folder inside the container" htmlFor={`certificate-target-${index}`} hint={<>The files are in its <span className="mono">current</span> folder, readable by that group.</>}>
                <Input id={`certificate-target-${index}`} className="font-mono" required disabled={busy} value={consumer.target} onChange={(event) => change(index, { target: event.target.value })} />
              </Field>
              {consumers.length > 1 && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConsumers((current) => current.filter((_, row) => row !== index))}>Remove this service</Button>}
            </div>
          ))}
          <div><Button type="button" variant="outline" size="sm" disabled={busy || consumers.length >= 32} onClick={() => setConsumers((current) => [...current, newConsumer()])}><Plus size={14} />Another service</Button></div>
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        </form>
      </Panel>
    </section>
  );
}
