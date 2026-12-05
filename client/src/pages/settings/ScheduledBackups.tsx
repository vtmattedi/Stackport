import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock, Download, Loader } from "lucide-react";
import { api } from "../../api/client";
import type { BackupSchedule, BackupScheduleSettings, BackupScheduleUpdate, ScheduledBackupRun, ScheduledBackupScope } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { useConfirm } from "../../components/ConfirmDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { CheckRow, Field } from "../../components/ui/field";
import { NumberInput } from "../../components/NumberInput";
import { Stack } from "../../components/ui/stack";
import { Switch } from "../../components/ui/switch";
import { Hint, Prose } from "../../components/ui/text";
import { notify } from "../../lib/notify";
import { BackupPassphrase } from "./BackupPassphrase";

type Save = (changes: BackupScheduleUpdate) => Promise<BackupScheduleSettings>;
const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
  .map((label, value) => ({ label, value: String(value) }));
const timeOptions = (count: number) => Array.from({ length: count }, (_, index) => {
  const value = String(index).padStart(2, "0");
  return { value, label: value };
});
const hours = timeOptions(24);
const minutes = timeOptions(60);
const scopeLabel: Record<ScheduledBackupScope, string> = { configuration: "Configuration", full: "Full instance" };
const archiveStatus = { queued: "Queued", running: "Creating archive", done: "Verified locally", failed: "Archive failed", missed: "Missed window", canceled: "Schedule changed" };
const uploadStatus = { disabled: "Local only", pending: "Upload queued", uploading: "Uploading to B2", retrying: "Upload retry pending", done: "Uploaded to B2", failed: "Upload failed" };
const date = (value: number | null) => value === null ? "None yet" : new Date(value).toLocaleString();

function PassphraseForm({ configured, save }: { configured: boolean; save: Save }) {
  const [passphrase, setPassphrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (configured && !(await confirm({ title: "Replace the backup passphrase?", description: "The new .spkey cannot open older backups. Keep the earlier .spkey or passphrase for every archive it protects.", confirmLabel: "Replace passphrase" }))) return;
    setBusy(true);
    try {
      await save({ passphrase });
      setPassphrase("");
      setRepeat("");
      notify.success("Archive passphrase saved.");
    } catch (error) { notify.error(error, "Could not save the archive passphrase"); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit}>
      <Stack gap={3}>
        <h3 className="text-sm font-semibold">Encryption passphrase</h3>
        <Prose>{configured ? "The passphrase is saved encrypted on this instance. Older archives still need the .spkey or passphrase used to create them." : "Save an encrypted passphrase before enabling an automatic backup schedule."}</Prose>
        <BackupPassphrase value={passphrase} onChange={setPassphrase} repeat={{ value: repeat, onChange: setRepeat }} />
        <div><Button type="submit" variant="outline" size="sm" disabled={busy || passphrase.length < 12 || passphrase.length > 1024 || passphrase !== repeat}>{configured ? "Replace passphrase" : "Save passphrase"}</Button></div>
      </Stack>
    </form>
  );
}

function ScheduleForm({ schedule, configured, busy, save, reload }: {
  schedule: BackupSchedule; configured: boolean; busy: boolean; save: Save; reload: () => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(schedule);
  const [retention, setRetention] = useState<number | null>(schedule.keepCount);
  const [window, setWindow] = useState<number | null>(schedule.windowMinutes ?? 120);
  const [pending, setPending] = useState(false);
  const full = schedule.scope === "full";
  const id = `backup-${schedule.scope}`;
  const [hour, minute] = draft.timeUtc.split(":");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (retention === null || (full && window === null)) return;
    setPending(true);
    const { enabled, timeUtc, weekday } = draft;
    const keepCount = retention;
    try {
      await save(full ? { full: { enabled, timeUtc, keepCount, weekday,
        windowMinutes: Number(window) } } : { configuration: { enabled, timeUtc, keepCount, weekday } });
      notify.success(`${scopeLabel[schedule.scope]} schedule saved.`);
    } catch (error) { notify.error(error, "Could not save the schedule"); }
    finally { setPending(false); }
  }
  async function runNow() {
    setPending(true);
    try {
      await api.runScheduledBackup(schedule.scope);
      await reload();
      notify.success("Backup queued.");
    } catch (error) { notify.error(error, "Could not queue the backup"); }
    finally { setPending(false); }
  }
  return (
    <form onSubmit={submit} className="rounded border border-[var(--border)] p-4">
      <Stack gap={3}>
        <CheckRow title={full ? "Configuration and project data" : "Configuration only"}
          hint={full ? "Copies supported volumes while projects run. Plan and test database recovery using the database's own backup tools." : "Includes instance settings, project definitions, managed env files, and uploaded source."}
          control={<Switch aria-label={full ? "Enable full backups" : "Enable configuration backups"} checked={draft.enabled} onCheckedChange={(enabled) => setDraft({ ...draft, enabled })} />} />
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <Field label="Frequency" htmlFor={`${id}-frequency`} className="sm:col-start-1"><AppSelect id={`${id}-frequency`} value={draft.weekday === null ? "daily" : "weekly"} options={[{ value: "daily", label: "Daily" }, { value: "weekly", label: "Weekly" }]}
            onValueChange={(frequency) => setDraft({ ...draft, weekday: frequency === "daily" ? null : 0 })} /></Field>
          <div className="grid grid-cols-2 gap-2" role="group" aria-label="Start time in UTC">
            <Field label="Hour (UTC)" htmlFor={`${id}-hour`}><AppSelect id={`${id}-hour`} value={hour} options={hours} onValueChange={(value) => setDraft({ ...draft, timeUtc: `${value}:${minute}` })} /></Field>
            <Field label="Minute" htmlFor={`${id}-minute`}><AppSelect id={`${id}-minute`} value={minute} options={minutes} onValueChange={(value) => setDraft({ ...draft, timeUtc: `${hour}:${value}` })} /></Field>
          </div>
          {draft.weekday !== null && <Field label="Day of week" htmlFor={`${id}-day`}><AppSelect id={`${id}-day`} value={String(draft.weekday)} options={weekdays} onValueChange={(day) => setDraft({ ...draft, weekday: Number(day) })} /></Field>}
          <Field label="Local copies to keep" htmlFor={`${id}-keep`}>
            <NumberInput id={`${id}-keep`} min={1} max={90} value={retention} onValueChange={setRetention} />
          </Field>
          {full && <Field label="Start window" htmlFor={`${id}-window`}>
            <NumberInput id={`${id}-window`} min={30} max={720} suffix="min" value={window} onValueChange={setWindow} />
          </Field>}
        </div>
        {full && <Hint>New project copies can start during this window. Copies already running can finish after it closes.</Hint>}
        <Hint>{schedule.nextRun === null ? "Schedule disabled." : `Next run ${date(schedule.nextRun)} (local time).`}</Hint>
        {draft.enabled && !configured && <Hint>Save an archive passphrase to enable this schedule.</Hint>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={pending || retention === null || (full && window === null) || (draft.enabled && !configured)}>Save schedule</Button>
          <Button type="button" variant="outline" size="sm" disabled={pending || busy || !configured} onClick={() => void runNow()}>Run now</Button>
        </div>
      </Stack>
    </form>
  );
}

function RunHistory({ runs, reload }: { runs: ScheduledBackupRun[]; reload: () => Promise<unknown> }) {
  const [retrying, setRetrying] = useState<string | null>(null);
  async function retry(id: string) {
    setRetrying(id);
    try { await api.retryBackupUpload(id); await reload(); }
    catch (error) { notify.error(error, "Could not retry the upload"); }
    finally { setRetrying(null); }
  }
  return runs.length === 0 ? <Hint>No scheduled backups have run yet.</Hint> : (
    <ul className="grid gap-2">
      {runs.map((run) => (
        <li className="rounded border border-[var(--border)] p-3 text-sm" key={run.id}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <strong>{scopeLabel[run.scope]}</strong><span>{date(run.createdAt)}</span>
            <span>{run.archiveState === "done" && !run.localAvailable ? "Local copy expired" : archiveStatus[run.archiveState]}</span>
            {run.archiveState === "done" && <span>{uploadStatus[run.uploadState]}</span>}
            {run.localAvailable && <Button asChild variant="outline" size="sm"><a href={api.scheduledBackupDownloadUrl(run.id)} download><Download size={13} />Download</a></Button>}
            {run.localAvailable && (run.uploadState === "failed" || run.uploadState === "retrying") &&
              <Button variant="outline" size="sm" disabled={retrying === run.id} onClick={() => void retry(run.id)}>Retry upload</Button>}
          </div>
          {run.archiveError && <div className="mt-2 text-[var(--danger)]">{run.archiveError}</div>}
          {run.uploadError && <div className="mt-2 text-[var(--danger)]">{run.uploadError}{run.uploadRetryAt ? ` Next retry ${date(run.uploadRetryAt)}.` : ""}</div>}
          {run.uploadState === "done" && run.objectKey && <Hint>Restore from B2 using <code className="break-all">{run.bucket}/{run.objectKey}</code>.</Hint>}
        </li>
      ))}
    </ul>
  );
}

export function ScheduledBackups({ showProviders }: { showProviders: () => void }) {
  const status = useQuery({ queryKey: ["backup", "scheduled"], queryFn: api.getScheduledBackups, refetchInterval: 5_000 });
  async function save(changes: BackupScheduleUpdate) {
    const settings = await api.updateBackupSchedule(changes);
    await status.refetch();
    return settings;
  }
  if (!status.data) return <section className="card"><div className="card-title"><CalendarClock size={13} />Scheduled backups</div>
    {status.error ? <Alert variant="destructive"><AlertDescription>{status.error.message}</AlertDescription></Alert> : <Loader className="spin" size={16} aria-label="Loading backup settings" />}
  </section>;

  const { settings, runs, latest, recoveringProjects } = status.data;
  const busy = recoveringProjects || runs.some((run) => run.archiveState === "queued" || run.archiveState === "running");
  return <>
    <section className="card">
      <div className="card-title"><CalendarClock size={13} />Scheduled backups</div>
      <Stack gap={4}>
        <PassphraseForm configured={settings.passphraseConfigured} save={save} />
        <h3 className="text-sm font-semibold">Backup schedules</h3>
        <div className="grid items-start gap-3 xl:grid-cols-2">
          {settings.schedules.map((schedule) => <ScheduleForm key={schedule.scope} schedule={schedule} configured={settings.passphraseConfigured} busy={busy} save={save} reload={status.refetch} />)}
        </div>
      </Stack>
    </section>
    <section className="card">
      <div className="card-title">Backup destinations and history</div>
      <Stack gap={4}>
        <Stack gap={2}>
          <Hint>{settings.b2?.enabled ? "Verified local archives are uploaded to Backblaze B2 automatically." : "Archives stay local. Enable an external destination to upload after verification."}</Hint>
          <div><Button type="button" variant="outline" size="sm" onClick={showProviders}>Configure external backups</Button></div>
        </Stack>
        {recoveringProjects && <Alert variant="destructive"><AlertDescription>Stackport is still recovering projects stopped by a full backup. New backups wait for recovery.</AlertDescription></Alert>}
        <div className="grid gap-2 sm:grid-cols-2">
          {latest.map((entry) => <div key={entry.scope} className="text-sm">
            <strong>{scopeLabel[entry.scope]}</strong>
            <div>Latest local copy <span className="muted-text">{date(entry.localAt)}</span></div>
            <div>Last verified B2 upload <span className="muted-text">{date(entry.uploadedAt)}</span></div>
          </div>)}
        </div>
        <RunHistory runs={runs} reload={status.refetch} />
      </Stack>
    </section>
  </>;
}
