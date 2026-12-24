import { useState } from "react";
import { useUnsavedChanges } from "../../components/UnsavedChanges";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader, Mail, Save, Send } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { NotificationConfig } from "../../api/types";
import { ApiKeySelect } from "../../components/ApiKeySelect";
import { AppSelect } from "../../components/AppSelect";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { CheckRow, Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import { Hint } from "../../components/ui/text";

const CONFIG_KEY = ["notifications", "email"];
const PROVIDERS = [{ value: "resend", label: "Resend" }, { value: "mw", label: "MW Email Service" }];
type EmailDraft = Pick<NotificationConfig, "enabled" | "provider" | "credentialId" | "fromAddress" | "toAddress">;

export function EmailNotifications({ onDelivery }: { onDelivery: () => void }) {
  const cache = useQueryClient();
  const config = useQuery({ queryKey: CONFIG_KEY, queryFn: api.getNotificationConfig });
  const credentials = useQuery({ queryKey: ["credentials"], queryFn: api.listCredentials });
  const [draft, setDraft] = useState<EmailDraft | null>(null);
  const [working, setWorking] = useState<"save" | "test" | null>(null);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null);

  const saved = config.data;
  const form = draft ?? saved;
  const apiKeys = (credentials.data ?? []).filter((cred) => cred.type === "api_key");
  const keyError = credentials.error ? "The credential vault is unavailable." : undefined;
  const needsKey = !credentials.isLoading && apiKeys.length === 0;
  const changed = !!saved && !!draft && (
    draft.enabled !== saved.enabled || draft.provider !== saved.provider || draft.credentialId !== saved.credentialId ||
    draft.fromAddress !== saved.fromAddress || draft.toAddress !== saved.toAddress
  );
  useUnsavedChanges(changed);
  const testBlocked = !saved?.hasApiKey || !saved.fromAddress || !saved.toAddress
    ? "Save an API key and both email addresses to send a test." : undefined;
  const testHelp = changed ? "Save your email changes before sending a test." : testBlocked;

  async function save() {
    if (!draft || !changed || working) return;
    setWorking("save");
    setFeedback(null);
    try {
      const { enabled, provider, credentialId, fromAddress, toAddress } = draft;
      const result = await api.updateNotificationConfig({ enabled, provider, credentialId, fromAddress, toAddress });
      cache.setQueryData(CONFIG_KEY, result);
      setDraft(null);
      setFeedback({ error: false, message: "Email settings saved." });
    } catch (error) {
      setFeedback({ error: true, message: error instanceof Error ? error.message : "Could not save email settings." });
    } finally {
      setWorking(null);
    }
  }

  async function test() {
    if (changed || testBlocked || working) return;
    setWorking("test");
    setFeedback(null);
    try {
      await api.testNotification();
      setFeedback({ error: false, message: "Test email sent." });
    } catch (error) {
      setFeedback({ error: true, message: error instanceof Error ? error.message : "Could not send the test email." });
    } finally {
      setWorking(null);
      onDelivery();
    }
  }

  return (
    <section className="card" aria-labelledby="email-notifications-heading">
      <h3 className="card-title" id="email-notifications-heading"><Mail size={14} />Email alerts</h3>
      {config.error && !saved ? (
        <div className="form-actions"><Hint role="alert">{config.error.message}</Hint><Button variant="outline" onClick={() => void config.refetch()}>Retry</Button></div>
      ) : !form ? <Hint role="status">Loading saved email settings…</Hint> : (
        <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <CheckRow title="Enable email alerts" hint={saved?.enabled ? "Email alerts are on." : "Email alerts are off."}
            control={<Switch checked={form.enabled} onCheckedChange={(enabled) => setDraft({ ...form, enabled })} disabled={!!working} />} />
          <fieldset disabled={!!working} className="form-fields min-w-0">
            <legend className="sr-only">Email delivery settings</legend>
            <Field label="Provider" htmlFor="email-provider">
              <AppSelect id="email-provider" value={form.provider} disabled={!!working} options={PROVIDERS}
                onValueChange={(value) => setDraft({ ...form, provider: value as EmailDraft["provider"] })} />
            </Field>
            <Field label="API key" htmlFor="email-api-key" error={keyError}
              hint={needsKey ? <>Add an API key in the <Link className="ext-link" to="/settings/credentials">credential vault</Link>.</> : undefined}>
              <ApiKeySelect id="email-api-key" aria-describedby={keyError || needsKey ? "email-api-key-help" : undefined}
                value={form.credentialId} disabled={!!working || credentials.isLoading}
                onValueChange={(credentialId) => setDraft({ ...form, credentialId })} credentials={apiKeys}
                placeholder={form.provider === "mw" ? "MW Email Service API key" : "Resend API key"} />
            </Field>
            <Field label="From address" htmlFor="email-from" hint="Use an address verified with your email provider.">
              <Input id="email-from" type="email" aria-describedby="email-from-help" value={form.fromAddress}
                onChange={(event) => setDraft({ ...form, fromAddress: event.target.value })} placeholder="alerts@yourdomain.com" required={form.enabled} />
            </Field>
            <Field label="To address" htmlFor="email-to">
              <Input id="email-to" type="email" value={form.toAddress}
                onChange={(event) => setDraft({ ...form, toAddress: event.target.value })} placeholder="you@example.com" required={form.enabled} />
            </Field>
          </fieldset>
          <div className="form-actions">
            <Button type="submit" disabled={!!working || !changed}>
              {working === "save" ? <Loader size={14} className="spin" /> : <Save size={14} />} Save email settings
            </Button>
            <Button type="button" variant="outline" disabled={!!working || !!testHelp} aria-describedby={testHelp ? "email-test-help" : undefined} onClick={() => void test()}>
              {working === "test" ? <Loader size={14} className="spin" /> : <Send size={14} />} Send test email
            </Button>
          </div>
          {testHelp && <Hint id="email-test-help">{testHelp}</Hint>}
          {feedback?.error ? <Alert variant="destructive"><AlertDescription>{feedback.message}</AlertDescription></Alert>
            : feedback && <p role="status" className="text-sm text-[var(--success)]">{feedback.message}</p>}
        </form>
      )}
    </section>
  );
}
