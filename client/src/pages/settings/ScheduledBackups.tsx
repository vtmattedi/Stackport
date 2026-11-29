import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock, Cloud, Download, Loader } from "lucide-react";
import { api } from "../../api/client";
import type { BackupSchedule, BackupScheduleSettings, BackupScheduleUpdate, ScheduledBackupRun, ScheduledBackupScope } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { useConfirm } from "../../components/ConfirmDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { CheckRow, Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Switch } from "../../components/ui/switch";
import { Hint, Prose } from "../../components/ui/text";
import { notify } from "../../lib/notify";

type Save = (changes: BackupScheduleUpdate) => Promise<BackupScheduleSettings>;
const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
  .map((label, value) => ({ label, value: String(value) }));
const scopeLabel: Record<ScheduledBackupScope, string> = { configuration: "Configuration", full: "Full instance" };
const archiveStatus = { queued: "Queued", running: "Creating archive", done: "Verified locally", failed: "Archive failed", missed: "Missed window", canceled: "Schedule changed" };
const uploadStatus = { disabled: "Local only", pending: "Upload queued", uploading: "Uploading to B2", retrying: "Upload retry pending", done: "Uploaded to B2", failed: "Upload failed" };
const date = (value: number | null) => value === null ? "None yet" : new Date(value).toLocaleString();

function PassphraseForm({ configured, save }: { configured: boolean; save: Save }) {
  const [passphrase, setPassphrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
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
        <Prose>Keep the archive passphrase separately from this server and Backblaze. Keep earlier passphrases while backups made with them are still retained.</Prose>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={configured ? "Replace archive passphrase" : "Archive passphrase"} htmlFor="schedule-pass" hint="At least 12 characters.">
            <Input id="schedule-pass" type="password" autoComplete="new-password" minLength={12} maxLength={1024} value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />
          </Field>
          <Field label="Repeat archive passphrase" htmlFor="schedule-pass-repeat">
            <Input id="schedule-pass-repeat" type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
          </Field>
        </div>
        <div><Button type="submit" variant="outline" size="sm" disabled={busy || passphrase.length < 12 || passphrase !== repeat}>{configured ? "Replace passphrase" : "Save passphrase"}</Button></div>
      </Stack>
    </form>
  );
}

function ScheduleForm({ schedule, configured, busy, save, reload }: {
  schedule: BackupSchedule; configured: boolean; busy: boolean; save: Save; reload: () => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(schedule);
  const [acknowledge, setAcknowledge] = useState(schedule.enabled);
  const [pending, setPending] = useState(false);
  const confirm = useConfirm();
  const full = schedule.scope === "full";
  const id = `backup-${schedule.scope}`;
  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    const { enabled, timeUtc, keepCount } = draft;
    try {
      await save(full ? { full: { enabled, timeUtc, keepCount, weekday: draft.weekday ?? 0,
        windowMinutes: draft.windowMinutes ?? 120, acknowledgeDowntime: acknowledge } } : { configuration: { enabled, timeUtc, keepCount } });
      notify.success(`${scopeLabel[schedule.scope]} schedule saved.`);
    } catch (error) { notify.error(error, "Could not save the schedule"); }
    finally { setPending(false); }
  }
  async function runNow() {
    if (full && !(await confirm({ title: "Run a full backup now?", description: "Stackport stops running projects one at a time to copy their data, then starts them again.", confirmLabel: "Run full backup" }))) return;
    setPending(true);
    try {
      await api.runScheduledBackup(schedule.scope, full);
      await reload();
      notify.success("Backup queued.");
    } catch (error) { notify.error(error, "Could not queue the backup"); }
    finally { setPending(false); }
  }
  return (
    <form onSubmit={submit} className="rounded border border-[var(--border)] p-4">
      <Stack gap={3}>
        <CheckRow title={full ? "Weekly full instance backup" : "Daily configuration backup"}
          hint={full ? "Includes supported project volumes and data. Running projects stop while they are copied." : "Includes instance settings, project definitions, managed env files, and uploaded source."}
          control={<Switch aria-label={full ? "Enable weekly full backups" : "Enable daily configuration backups"} checked={draft.enabled} onCheckedChange={(enabled) => setDraft({ ...draft, enabled })} />} />
        <div className="grid gap-3 sm:grid-cols-2">
          {full && <Field label="Day of week"><AppSelect value={String(draft.weekday ?? 0)} options={weekdays} onValueChange={(day) => setDraft({ ...draft, weekday: Number(day) })} /></Field>}
          <Field label="Start time (UTC)" htmlFor={`${id}-time`}>
            <Input id={`${id}-time`} type="time" required value={draft.timeUtc} onChange={(e) => setDraft({ ...draft, timeUtc: e.target.value })} />
          </Field>
          <Field label="Local copies to keep" htmlFor={`${id}-keep`}>
            <Input id={`${id}-keep`} type="number" min={1} max={90} required value={draft.keepCount} onChange={(e) => setDraft({ ...draft, keepCount: Number(e.target.value) })} />
          </Field>
          {full && <Field label="Maintenance window (minutes)" htmlFor={`${id}-window`} hint="A new project copy can start during this window. A copy in progress finishes and recovers even after it ends.">
            <Input id={`${id}-window`} type="number" min={30} max={720} required value={draft.windowMinutes ?? 120} onChange={(e) => setDraft({ ...draft, windowMinutes: Number(e.target.value) })} />
          </Field>}
        </div>
        {full && draft.enabled && <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={acknowledge} onCheckedChange={(value) => setAcknowledge(value === true)} />
          Allow Stackport to stop and restart projects during this window.
        </label>}
        <Hint>{schedule.nextRun === null ? "Schedule disabled." : `Next run ${date(schedule.nextRun)} (local time).`}</Hint>
        {draft.enabled && !configured && <Hint>Save an archive passphrase to enable this schedule.</Hint>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={pending || (draft.enabled && (!configured || (full && !acknowledge)))}>Save schedule</Button>
          <Button type="button" variant="outline" size="sm" disabled={pending || busy || !configured} onClick={() => void runNow()}>Run now</Button>
        </div>
      </Stack>
    </form>
  );
}

function BackblazeForm({ destination, save }: { destination: BackupScheduleSettings["b2"]; save: Save }) {
  const [region, setRegion] = useState(destination?.region ?? "");
  const [bucket, setBucket] = useState(destination?.bucket ?? "");
  const [prefix, setPrefix] = useState(destination?.prefix ?? "");
  const [keyId, setKeyId] = useState(destination?.keyId ?? "");
  const [applicationKey, setApplicationKey] = useState("");
  const [pending, setPending] = useState(false);
  const confirm = useConfirm();
  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    try {
      await save({ b2: { region: region.trim(), bucket: bucket.trim(), prefix: prefix.trim(), keyId, applicationKey: applicationKey || undefined } });
      setApplicationKey("");
      notify.success("Backblaze B2 destination saved.");
    } catch (error) { notify.error(error, "Could not save the Backblaze destination"); }
    finally { setPending(false); }
  }
  async function test() {
    setPending(true);
    try { await api.testBackupDestination(); notify.success("Backblaze B2 listing and write access confirmed."); }
    catch (error) { notify.error(error, "Backblaze B2 connection test failed"); }
    finally { setPending(false); }
  }
  async function disconnect() {
    if (!(await confirm({ title: "Disconnect Backblaze B2?", description: "Future runs stay on this instance. Copies already in Backblaze stay there, and pending uploads need the original destination to retry.", confirmLabel: "Disconnect", destructive: true }))) return;
    setPending(true);
    try {
      await save({ b2: null });
      setKeyId("");
      setApplicationKey("");
      notify.success("Backblaze B2 disconnected.");
    } catch (error) { notify.error(error, "Could not disconnect Backblaze B2"); }
    finally { setPending(false); }
  }
  return (
    <section className="card">
      <div className="card-title"><Cloud size={13} />Backblaze B2</div>
      <form onSubmit={submit}>
        <Stack gap={3}>
          <Prose>{destination ? `Offsite upload is enabled for new runs to ${destination.bucket}.` : "Add an optional offsite copy of each completed scheduled backup."} Use a private bucket and a scoped key with list, read, and write access. Manage offsite retention in Backblaze.</Prose>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="B2 region" htmlFor="backup-b2-region"><Input id="backup-b2-region" placeholder="us-west-004" required value={region} onChange={(e) => setRegion(e.target.value)} /></Field>
            <Field label="Bucket" htmlFor="backup-b2-bucket"><Input id="backup-b2-bucket" required value={bucket} onChange={(e) => setBucket(e.target.value)} /></Field>
            <Field label="Object prefix (optional)" htmlFor="backup-b2-prefix"><Input id="backup-b2-prefix" value={prefix} onChange={(e) => setPrefix(e.target.value)} /></Field>
            <Field label="Application key ID" htmlFor="backup-b2-key-id"><Input id="backup-b2-key-id" required autoComplete="off" value={keyId} onChange={(e) => setKeyId(e.target.value)} /></Field>
            <Field label="Application key" htmlFor="backup-b2-key" hint={destination ? "Leave blank to keep the key for the saved key ID." : undefined}>
              <Input id="backup-b2-key" type="password" autoComplete="new-password" required={!destination || keyId.trim() !== destination.keyId} value={applicationKey} onChange={(e) => setApplicationKey(e.target.value)} />
            </Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={pending}>Save destination</Button>
            {destination && <>
              <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => void test()}>Test saved connection</Button>
              <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => void disconnect()}>Disconnect</Button>
            </>}
          </div>
        </Stack>
      </form>
    </section>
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

export function ScheduledBackups() {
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
        {settings.schedules.map((schedule) => <ScheduleForm key={schedule.scope} schedule={schedule} configured={settings.passphraseConfigured} busy={busy} save={save} reload={status.refetch} />)}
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
    <BackblazeForm destination={settings.b2} save={save} />
  </>;
}
