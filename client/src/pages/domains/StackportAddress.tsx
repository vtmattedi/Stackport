import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { NginxAppConfig } from "../../api/types";
import { SaveBar } from "../../components/SaveBar";
import { ServiceError } from "../../components/ServiceError";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { useUnsavedChanges } from "../../components/UnsavedChanges";
import { useSystem } from "../../context/SystemContext";
import { certificateNote } from "../../lib/ingress";
import { SwitchRow } from "../project/settings/parts";
import styles from "../project/settings/Settings.module.scss";

type Draft = Pick<NginxAppConfig, "enabled" | "domain" | "useSsl">;

/** Domains > This console: the hostname Stackport itself answers on. GitHub sends webhooks there too. */
export function StackportAddress() {
  const { system, refreshSystem, updateNginxAppConfig } = useSystem();
  const nginx = system?.nginx;
  const app = nginx?.layer?.app;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");

  const value = draft ?? app;
  const changed = !!draft && !!app && (draft.enabled !== app.enabled || draft.domain.trim() !== app.domain || draft.useSsl !== app.useSsl);
  useUnsavedChanges(changed);
  useEffect(() => { if (!changed) setDraft(null); }, [changed]);

  if (!nginx) return <p className={styles.scope}>Loading…</p>;
  if (!nginx.available || !app || !value) return <ServiceError service="Nginx" reason={nginx.reason} />;
  const change = (part: Partial<Draft>) => setDraft({ enabled: value.enabled, domain: value.domain, useSsl: value.useSsl, ...part });

  async function save() {
    if (!draft) return;
    setSaving(true);
    setFailure("");
    try {
      const final = await updateNginxAppConfig({ enabled: draft.enabled, domain: draft.domain.trim(), allowHttp: !draft.useSsl });
      if (final?.ok) setDraft(null);
      else setFailure(final?.log || "No output was kept.");
      refreshSystem();
    } finally {
      setSaving(false);
    }
  }

  const note = certificateNote(app.useSsl, system?.certbot?.entries?.find(({ domain }) => domain === app.domain));
  return (
    <section className={styles.section} style={{ maxWidth: 820 }} aria-labelledby="console-heading">
      <header><h2 id="console-heading">This console's address</h2><p>Open Stackport by name instead of by IP address and port. GitHub needs it to tell Stackport about pushes.</p></header>
      <div className={styles.card}>
        <SwitchRow title="Answer on a hostname" hint={`The proxy sends it to port ${app.port}. Projects cannot use that port while this is on.`} checked={value.enabled} onChange={(enabled) => change({ enabled })} />
        {(value.enabled || value.domain) && <>
          <Field label="Hostname" htmlFor="stackport-hostname" hint="Its DNS record has to point at this server first.">
            <Input id="stackport-hostname" type="text" autoCapitalize="none" spellCheck={false} placeholder="stackport.example.com" value={value.domain}
              onChange={(event) => change({ domain: event.target.value, ...(event.target.value.trim().toLowerCase() !== app.domain && { useSsl: true }) })} />
          </Field>
          <SwitchRow title="Require HTTPS" hint="Stackport gets a certificate before it moves to a new hostname, and sends plain HTTP to HTTPS." checked={value.useSsl} onChange={(useSsl) => change({ useSsl })} />
        </>}
        {app.enabled && app.domain && !changed && <p className={styles.scope}>
          Now at <a className="ext-link mono" href={`${app.useSsl ? "https" : "http"}://${app.domain}`}>{app.domain}</a>. {note.text}. <Link className="ext-link" to={`/domains/hostnames?q=${encodeURIComponent(app.domain)}`}>Certificate</Link>
        </p>}
      </div>
      {failure && <div role="alert"><p className="text-destructive">The address was not changed. Usually the DNS record does not point at this server yet.</p>
        <details><summary className="cursor-pointer text-sm">Details</summary><pre className="output-block">{failure}</pre></details></div>}
      <SaveBar shown={changed} saving={saving} disabled={value.enabled && !value.domain.trim()} onSave={() => void save()} onDiscard={() => { setDraft(null); setFailure(""); }} />
    </section>
  );
}
