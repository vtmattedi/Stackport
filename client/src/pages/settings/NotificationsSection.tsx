import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader, Send } from "lucide-react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import type { NotificationConfig, PushEventType } from "../../api/types";
import { ApiKeySelect } from "../../components/ApiKeySelect";
import { AppSelect } from "../../components/AppSelect";
import { SaveBar } from "../../components/SaveBar";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import { useUnsavedChanges } from "../../components/UnsavedChanges";
import { notify } from "../../lib/notify";
import { DELIVERY_HISTORY_KEY } from "../activity/NotificationHistory";
import settings from "../project/settings/Settings.module.scss";
import { SwitchRow } from "../project/settings/parts";
import { Devices } from "./notifications/Devices";
import { useEmailSettings } from "./notifications/useEmailSettings";
import { usePushSettings } from "./notifications/usePushSettings";
import { Group } from "./parts";
import parts from "./parts.module.scss";

/** What can be reported. Email goes out for three of them, all or none: the server has no choice per event there. */
const EVENTS: { type: PushEventType; label: string; email?: true }[] = [
  { type: "health_check", label: "A project stops answering", email: true },
  { type: "deploy_unhealthy", label: "A deploy leaves a project broken", email: true },
  { type: "deploy_blocked", label: "An automatic deploy is held back", email: true },
  { type: "rollback_failed", label: "Going back to the old version fails" },
  { type: "rollback_recovered", label: "The old version is back and works" },
  { type: "backup_failed", label: "A backup or its upload fails" },
  { type: "certificate_expiring", label: "A certificate is about to expire" },
  { type: "certificate_renewal_failed", label: "A certificate cannot be renewed" },
  { type: "system_update_failed", label: "A Stackport update fails" },
  { type: "hostinger_traffic_quota", label: "The VPS uses much of its traffic" },
];
const PROVIDERS = [{ value: "resend", label: "Resend" }, { value: "mw", label: "MW Email Service" }];

/** Settings > Notifications: one table of what is reported where, then how each way of reaching you is set up. */
export default function NotificationsSection() {
  const cache = useQueryClient();
  const [params] = useSearchParams();
  const email = useEmailSettings();
  const push = usePushSettings();
  const credentials = useQuery({ queryKey: ["credentials"], queryFn: api.listCredentials });
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");
  const changed = email.changed || push.changed;
  useUnsavedChanges(changed);
  const refreshHistory = () => void cache.invalidateQueries({ queryKey: DELIVERY_HISTORY_KEY });

  if (params.get("view") === "history") return <Navigate to={`/activity/notifications${params.get("channel") ? `?channel=${params.get("channel")}` : ""}`} replace />;

  async function save() {
    setSaving(true);
    setError("");
    try {
      if (email.changed) await email.save();
      if (push.changed) await push.save();
      notify.success("Notification settings saved.");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "The settings were not saved."); }
    finally { setSaving(false); }
  }
  async function testEmail() {
    setTesting(true);
    try { await api.testNotification(); notify.success("Test email sent."); }
    catch (failure) { notify.error(failure, "The test email was not sent"); }
    finally { setTesting(false); refreshHistory(); }
  }

  const { form } = email;
  const { draft } = push;
  const keys = (credentials.data ?? []).filter(({ type }) => type === "api_key");
  const problem = email.problem ?? push.problem;
  return (
    <div className={parts.page}>
      <Group id="events" title="What you hear about" description={<>Alerts already sent are in <Link className="ext-link" to="/activity/notifications">Activity</Link>.</>}>
        <div className={parts.list}>
          <table className={parts.events}>
            <thead><tr><th scope="col">When</th><th scope="col">Email</th><th scope="col">Push</th></tr></thead>
            <tbody>{EVENTS.map(({ type, label, email: emailed }) => (
              <tr key={type}>
                <td>{label}</td>
                <td>{!emailed ? <small aria-label="Not sent by email">—</small> : form?.enabled ? <Check size={17} aria-label="Sent by email" /> : <small>Off</small>}</td>
                <td>{draft && <Switch aria-label={`Push: ${label}`} checked={draft.enabled && draft.events[type]} disabled={!draft.enabled || saving} onCheckedChange={(on) => push.setDraft({ ...draft, events: { ...draft.events, [type]: on } })} />}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </Group>

      <Group id="push" views={["push"]} title="Push to phones and browsers">
        {push.loadError ? <div className={parts.list}><p className={parts.empty} role="alert">{push.loadError} <Button type="button" variant="outline" size="sm" onClick={() => void push.load()}>Try again</Button></p></div>
          : !draft ? <div className={parts.list}><p className={parts.empty}>Loading…</p></div> : <>
            <div className={settings.card}>
              <SwitchRow title="Send push alerts" hint="To every device below." checked={draft.enabled} disabled={saving} onChange={(enabled) => push.setDraft({ ...draft, enabled })} />
              {draft.enabled && <Field className="max-w-md" label="Your email, or an HTTPS address" htmlFor="push-contact" hint="The push services of Google, Apple and Mozilla ask for a contact. Nobody else sees it.">
                <Input id="push-contact" maxLength={300} value={draft.subject} disabled={saving} placeholder="you@example.com" onChange={(event) => push.setDraft({ ...draft, subject: event.target.value })} />
              </Field>}
              {push.status?.queueWarning && <p role="alert" className="text-sm text-[var(--warning)]">{push.status.queueWarning}</p>}
            </div>
            <Devices push={push} onDelivery={refreshHistory} />
          </>}
      </Group>

      <Group id="email" title="Email" actions={email.saved?.enabled && <Button type="button" variant="outline" disabled={testing || email.changed || !email.ready} title={email.changed ? "Save the changes first" : email.ready ? undefined : "Email is not set up yet"} onClick={() => void testEmail()}>{testing ? <Loader size={14} className="spin" /> : <Send size={14} />}Send a test</Button>}>
        {!form ? <div className={parts.list}><p className={parts.empty}>{email.error ? email.error.message : "Loading…"}</p></div> : (
          <div className={settings.card}>
            <SwitchRow title="Send email alerts" hint="For the first three events above." checked={form.enabled} disabled={saving} onChange={(enabled) => email.edit({ enabled })} />
            {form.enabled && <div className={settings.fields}>
              <Field label="From" htmlFor="email-from" hint="The provider must have verified this address."><Input id="email-from" type="email" value={form.fromAddress} disabled={saving} placeholder="alerts@example.com" onChange={(event) => email.edit({ fromAddress: event.target.value })} /></Field>
              <Field label="To" htmlFor="email-to"><Input id="email-to" type="email" value={form.toAddress} disabled={saving} placeholder="you@example.com" onChange={(event) => email.edit({ toAddress: event.target.value })} /></Field>
              <Field label="Provider" htmlFor="email-provider"><AppSelect id="email-provider" value={form.provider} disabled={saving} options={PROVIDERS} onValueChange={(value) => email.edit({ provider: value as NotificationConfig["provider"] })} /></Field>
              <Field label="API key" htmlFor="email-api-key" error={credentials.error ? "The saved keys could not be read." : undefined}><ApiKeySelect id="email-api-key" value={form.credentialId} disabled={saving || credentials.isLoading} credentials={keys} placeholder="Choose a key" onValueChange={(credentialId) => email.edit({ credentialId })} /></Field>
            </div>}
          </div>
        )}
      </Group>
      <SaveBar shown={changed} saving={saving} disabled={!!problem} error={error || (problem ?? undefined)} onSave={() => void save()} onDiscard={() => { email.discard(); push.discard(); setError(""); }} />
    </div>
  );
}
