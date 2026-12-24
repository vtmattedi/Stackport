import { useState } from "react";
import { useUnsavedChanges } from "../../components/UnsavedChanges";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GitBranch, Loader, RefreshCw, Save } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { GitHubPollerConfig } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { Disclosure } from "../../components/Disclosure";
import { GitHubTokenSelect } from "../../components/GitHubTokenSelect";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Field, CheckRow } from "../../components/ui/field";
import { Hint } from "../../components/ui/text";
import { Switch } from "../../components/ui/switch";
import { formatShortDateTime } from "../../lib/format";

const POLLER_KEY = ["github-poller"];
const INTERVALS = [
  { label: "1 minute", value: "60" },
  { label: "5 minutes", value: "300" },
  { label: "15 minutes", value: "900" },
  { label: "30 minutes", value: "1800" },
  { label: "1 hour", value: "3600" },
];
type TriggerDraft = Pick<GitHubPollerConfig, "enabled" | "credentialId" | "pollIntervalS" | "webhookSafetyCheck">;

export default function DeployTriggersSection() {
  const cache = useQueryClient();
  const configuration = useQuery({ queryKey: POLLER_KEY, queryFn: api.getGithubPollerConfig, refetchInterval: 10_000 });
  const credentials = useQuery({ queryKey: ["credentials"], queryFn: api.listCredentials });
  const [draft, setDraft] = useState<TriggerDraft | null>(null);
  const [working, setWorking] = useState<"save" | "poll" | null>(null);
  const [result, setResult] = useState<{ message: string; error?: boolean } | null>(null);
  const saved = configuration.data;
  const form = draft ?? saved;
  const tokens = credentials.data?.filter(({ type }) => type === "github") ?? [];
  const changed = !!draft && !!saved && (
    draft.enabled !== saved.enabled || draft.credentialId !== saved.credentialId ||
    draft.pollIntervalS !== saved.pollIntervalS || draft.webhookSafetyCheck !== saved.webhookSafetyCheck
  );
  useUnsavedChanges(changed);

  async function save() {
    if (!draft || !changed || working) return;
    setWorking("save");
    setResult(null);
    try {
      const { enabled, credentialId, pollIntervalS, webhookSafetyCheck } = draft;
      const config = await api.updateGithubPollerConfig({ enabled, credentialId, pollIntervalS, webhookSafetyCheck });
      cache.setQueryData(POLLER_KEY, config);
      setDraft(null);
      setResult({ message: "Deploy trigger settings saved." });
    } catch (error) {
      setResult({ message: error instanceof Error ? error.message : "Could not save deploy trigger settings.", error: true });
    } finally { setWorking(null); }
  }

  async function poll() {
    if (!saved?.enabled || working || changed) return;
    setWorking("poll");
    setResult(null);
    try {
      await api.triggerGithubPoll();
      setResult({ message: "Poll requested. The latest result appears below." });
      void cache.invalidateQueries({ queryKey: POLLER_KEY });
    } catch (error) {
      setResult({ message: error instanceof Error ? error.message : "Could not start the poll.", error: true });
    } finally { setWorking(null); }
  }

  return <section className="card grid gap-4" aria-labelledby="deploy-triggers-heading">
    <h3 id="deploy-triggers-heading" className="card-title"><GitBranch size={14} />Deploy triggers</h3>
    {configuration.error && <Hint role="alert">{configuration.error.message}</Hint>}
    {configuration.isLoading ? <Hint role="status">Loading deploy trigger settings…</Hint> : form && (
      <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <section className="grid gap-3" aria-labelledby="poller-heading">
          <h4 id="poller-heading" className="text-sm font-semibold">GitHub poller</h4>
          <CheckRow title="Enable scheduled polling" hint="Checks projects that use the poller trigger."
            control={<Switch checked={form.enabled} disabled={!!working} onCheckedChange={(enabled) => setDraft({ ...form, enabled })} />} />
          <div className="form-fields">
            <Field label="Poll interval" htmlFor="github-poll-interval">
              <AppSelect id="github-poll-interval" value={String(form.pollIntervalS)} disabled={!!working}
                options={INTERVALS.some(({ value }) => value === String(form.pollIntervalS)) ? INTERVALS : [...INTERVALS, { value: String(form.pollIntervalS), label: form.pollIntervalS + " seconds" }]}
                onValueChange={(value) => setDraft({ ...form, pollIntervalS: Number(value) })} />
            </Field>
            <Field label="Fallback GitHub token" htmlFor="github-poll-token" error={credentials.error?.message}
              hint={tokens.length === 0 ? <>Save a GitHub token under <Link className="ext-link" to="/settings/credentials">Credentials</Link> to check private repositories that use a token.</>
                : "Used when a token-based project has no token of its own."}>
              <GitHubTokenSelect id="github-poll-token" credentials={tokens} value={form.credentialId} disabled={!!working || credentials.isLoading}
                autoSelectDefault={false} placeholder="Public repository access" noneLabel="Public repository access"
                onValueChange={(credentialId) => setDraft({ ...form, credentialId })} />
            </Field>
          </div>
        </section>
        <section className="grid gap-2 border-t border-border pt-3" aria-labelledby="webhook-triggers-heading">
          <h4 id="webhook-triggers-heading" className="text-sm font-semibold">Webhooks</h4>
          <Hint>GitHub App webhooks are managed in Connection. Project repository hooks are managed in each project's source settings.</Hint>
          {saved?.webhookBaseUrl
            ? <Hint className="wrap-anywhere">App webhook endpoint <code>{saved.webhookBaseUrl + "/api/hooks/github/app"}</code></Hint>
            : <Hint>{saved?.webhookUnavailableReason ?? "Configure the console HTTPS address to receive GitHub webhooks."}</Hint>}
          <CheckRow title="Check repository webhooks for missed pushes"
            hint="The poller includes webhook projects when their last check was 30 minutes ago or more."
            control={<Switch checked={form.webhookSafetyCheck} disabled={!!working}
              onCheckedChange={(webhookSafetyCheck) => setDraft({ ...form, webhookSafetyCheck })} />} />
        </section>
        <div className="form-actions">
          <Button type="submit" size="sm" disabled={!!working || !changed}>
            {working === "save" ? <Loader size={13} className="spin" /> : <Save size={13} />} Save trigger settings
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => void poll()} disabled={!!working || !saved?.enabled || changed}>
            {working === "poll" ? <Loader size={13} className="spin" /> : <RefreshCw size={13} />} Poll now
          </Button>
          {changed && <Hint>Unsaved changes</Hint>}
        </div>
        {result?.error ? <Alert variant="destructive"><AlertDescription>{result.message}</AlertDescription></Alert> :
          result && <Hint role="status">{result.message}</Hint>}
        <div className="grid gap-2">
          <Hint>Last poll {formatShortDateTime(saved?.lastPolledAt, "never")}</Hint>
          {saved?.lastError && <Hint role="alert" className="text-destructive">{saved.lastError}</Hint>}
          {saved?.lastPollOutput && <Disclosure title="Last poll output"><pre className="output-block">{saved.lastPollOutput}</pre></Disclosure>}
        </div>
      </form>
    )}
  </section>;
}
