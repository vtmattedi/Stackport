import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../../api/client";
import type { GitHubPollerConfig } from "../../../api/types";
import { AppSelect } from "../../../components/AppSelect";
import { GitHubTokenSelect } from "../../../components/GitHubTokenSelect";
import { SaveBar } from "../../../components/SaveBar";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { useUnsavedChanges } from "../../../components/UnsavedChanges";
import { formatTimeAgo } from "../../../lib/format";
import { notify } from "../../../lib/notify";
import settings from "../../project/settings/Settings.module.scss";
import { SwitchRow } from "../../project/settings/parts";
import { Group } from "../parts";
import parts from "../parts.module.scss";

const POLLER_KEY = ["github-poller"];
const INTERVALS = [
  { label: "Every minute", value: "60" },
  { label: "Every 5 minutes", value: "300" },
  { label: "Every 15 minutes", value: "900" },
  { label: "Every 30 minutes", value: "1800" },
  { label: "Every hour", value: "3600" },
];
type Draft = Pick<GitHubPollerConfig, "enabled" | "credentialId" | "pollIntervalS" | "webhookSafetyCheck">;

/** For projects GitHub does not tell about pushes: Stackport asks on a timer. */
export function CommitChecks() {
  const cache = useQueryClient();
  const configuration = useQuery({ queryKey: POLLER_KEY, queryFn: api.getGithubPollerConfig, refetchInterval: 10_000 });
  const credentials = useQuery({ queryKey: ["credentials"], queryFn: api.listCredentials });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [working, setWorking] = useState<"save" | "poll" | null>(null);
  const [error, setError] = useState("");
  const saved = configuration.data;
  const form = draft ?? saved;
  const tokens = credentials.data?.filter(({ type }) => type === "github") ?? [];
  const changed = !!draft && !!saved && (draft.enabled !== saved.enabled || draft.credentialId !== saved.credentialId
    || draft.pollIntervalS !== saved.pollIntervalS || draft.webhookSafetyCheck !== saved.webhookSafetyCheck);
  useUnsavedChanges(changed);

  async function save() {
    if (!draft) return;
    setWorking("save");
    setError("");
    try {
      const { enabled, credentialId, pollIntervalS, webhookSafetyCheck } = draft;
      cache.setQueryData(POLLER_KEY, await api.updateGithubPollerConfig({ enabled, credentialId, pollIntervalS, webhookSafetyCheck }));
      setDraft(null);
      notify.success("Saved.");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "The settings were not saved."); }
    finally { setWorking(null); }
  }
  async function poll() {
    setWorking("poll");
    try {
      await api.triggerGithubPoll();
      notify.success("Checking for new commits now.");
      void cache.invalidateQueries({ queryKey: POLLER_KEY });
    } catch (failure) { notify.error(failure, "The check did not start"); }
    finally { setWorking(null); }
  }

  const interval = String(form?.pollIntervalS ?? "");
  return (
    <Group id="triggers" views={["triggers"]} title="Checking for new commits" description="For projects that deploy on their own but are not told about pushes by GitHub."
      actions={saved?.enabled && <Button type="button" variant="outline" disabled={!!working || changed} onClick={() => void poll()}>{working === "poll" ? <Loader size={14} className="spin" /> : <RefreshCw size={14} />}Check now</Button>}>
      {!form ? <div className={parts.list}><p className={parts.empty}>{configuration.error?.message ?? "Loading…"}</p></div> : (
        <div className={settings.card}>
          <SwitchRow title="Check on a timer" hint={saved?.lastPolledAt ? `Last checked ${formatTimeAgo(saved.lastPolledAt)}` : "Not checked yet"} checked={form.enabled} disabled={!!working} onChange={(enabled) => setDraft({ ...form, enabled })} />
          {form.enabled && <>
            <div className={settings.fields}>
              <Field label="How often" htmlFor="poll-interval">
                <AppSelect id="poll-interval" value={interval} disabled={!!working} onValueChange={(value) => setDraft({ ...form, pollIntervalS: Number(value) })}
                  options={INTERVALS.some(({ value }) => value === interval) ? INTERVALS : [...INTERVALS, { value: interval, label: `Every ${interval} seconds` }]} />
              </Field>
              <Field label="Token for projects without their own" htmlFor="poll-token" error={credentials.error?.message}
                hint={tokens.length === 0 ? <>Private repositories need one: <Link className="ext-link" to="/settings/credentials?add=github">add a GitHub token</Link>.</> : undefined}>
                <GitHubTokenSelect id="poll-token" credentials={tokens} value={form.credentialId} disabled={!!working || credentials.isLoading} autoSelectDefault={false}
                  placeholder="None, public repositories only" noneLabel="None, public repositories only" onValueChange={(credentialId) => setDraft({ ...form, credentialId })} />
              </Field>
            </div>
            <SwitchRow title="Also check projects that use a webhook" hint="Every 30 minutes, in case GitHub's message got lost." checked={form.webhookSafetyCheck} disabled={!!working} onChange={(webhookSafetyCheck) => setDraft({ ...form, webhookSafetyCheck })} />
          </>}
          {saved?.lastError && <p role="alert" className="text-sm text-destructive wrap-anywhere">{saved.lastError}</p>}
          {saved?.lastPollOutput && <details><summary className="cursor-pointer text-sm text-[var(--dim)]">Output of the last check</summary><pre className="output-block mt-2">{saved.lastPollOutput}</pre></details>}
        </div>
      )}
      <SaveBar shown={changed} saving={working === "save"} error={error || undefined} onSave={() => void save()} onDiscard={() => { setDraft(null); setError(""); }} />
    </Group>
  );
}
