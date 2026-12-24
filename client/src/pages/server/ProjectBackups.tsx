import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Loader } from "lucide-react";
import { api } from "../../api/client";
import type { ProjectBackupRun, ProjectBackupSchedule } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { NumberInput } from "../../components/NumberInput";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { CheckRow, Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Switch } from "../../components/ui/switch";
import { Hint, Prose } from "../../components/ui/text";
import { notify } from "../../lib/notify";

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((label, value) => ({ label, value: String(value) }));
const timeOptions = (count: number) => Array.from({ length: count }, (_, index) => {
  const value = String(index).padStart(2, "0");
  return { value, label: value };
});
const hours = timeOptions(24);
const minutes = timeOptions(60);
const archiveStatus = { queued: "Queued", running: "Creating archive", done: "Verified locally", failed: "Archive failed", missed: "Missed", canceled: "Schedule changed" };
const uploadStatus = { disabled: "Local only", pending: "Upload queued", uploading: "Uploading to B2", retrying: "Upload retry pending", done: "Uploaded to B2", failed: "Upload failed" };
const date = (value: number | null) => value === null ? "None yet" : new Date(value).toLocaleString();

function ScheduleRow({ schedule, configured, busy, reload }: { schedule: ProjectBackupSchedule; configured: boolean; busy: boolean; reload: () => Promise<unknown> }) {
  const [draft, setDraft] = useState({ enabled: schedule.enabled, timeUtc: schedule.timeUtc, weekday: schedule.weekday });
  const [keepCount, setKeepCount] = useState<number | null>(schedule.keepCount);
  const [pending, setPending] = useState(false);
  const id = `project-schedule-${schedule.projectId}`;
  const [hour, minute] = draft.timeUtc.split(":");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (keepCount === null) return;
    setPending(true);
    try {
      await api.saveProjectBackupSchedule(schedule.projectId, { ...draft, keepCount });
      await reload();
      notify.success(`Backup schedule saved for ${schedule.projectName}.`);
    } catch (error) { notify.error(error, "Could not save the project's schedule"); }
    finally { setPending(false); }
  }
  async function runNow() {
    setPending(true);
    try {
      await api.runProjectBackup(schedule.projectId);
      await reload();
      notify.success(`Backup of ${schedule.projectName} queued.`);
    } catch (error) { notify.error(error, "Could not queue the project's backup"); }
    finally { setPending(false); }
  }
  return (
    <li className="rounded border border-[var(--border)] p-3">
      <form onSubmit={submit}>
        <Stack gap={3}>
          <CheckRow title={schedule.projectName} hint={schedule.nextRun === null ? "No schedule." : `Next run ${date(schedule.nextRun)} (local time).`}
            control={<Switch aria-label={`Back up ${schedule.projectName} on a schedule`} checked={draft.enabled} onCheckedChange={(enabled) => setDraft({ ...draft, enabled })} />} />
          {draft.enabled && <div className="grid items-start gap-3 sm:grid-cols-2">
            <Field label="Frequency" htmlFor={`${id}-frequency`}><AppSelect id={`${id}-frequency`} value={draft.weekday === null ? "daily" : "weekly"}
              options={[{ value: "daily", label: "Daily" }, { value: "weekly", label: "Weekly" }]}
              onValueChange={(frequency) => setDraft({ ...draft, weekday: frequency === "daily" ? null : 0 })} /></Field>
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="Start time in UTC">
              <Field label="Hour (UTC)" htmlFor={`${id}-hour`}><AppSelect id={`${id}-hour`} value={hour} options={hours} onValueChange={(value) => setDraft({ ...draft, timeUtc: `${value}:${minute}` })} /></Field>
              <Field label="Minute" htmlFor={`${id}-minute`}><AppSelect id={`${id}-minute`} value={minute} options={minutes} onValueChange={(value) => setDraft({ ...draft, timeUtc: `${hour}:${value}` })} /></Field>
            </div>
            {draft.weekday !== null && <Field label="Day of week" htmlFor={`${id}-day`}><AppSelect id={`${id}-day`} value={String(draft.weekday)} options={weekdays}
              onValueChange={(day) => setDraft({ ...draft, weekday: Number(day) })} /></Field>}
            <Field label="Local copies to keep" htmlFor={`${id}-keep`}><NumberInput id={`${id}-keep`} min={1} max={90} value={keepCount} onValueChange={setKeepCount} /></Field>
          </div>}
          {draft.enabled && !configured && <Hint>Save an archive passphrase to enable this schedule.</Hint>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={pending || keepCount === null || (draft.enabled && !configured)}>Save schedule</Button>
            <Button type="button" variant="outline" size="sm" disabled={pending || busy || !configured} onClick={() => void runNow()}>Back up now</Button>
          </div>
        </Stack>
      </form>
    </li>
  );
}

function RestoreForm({ run, reload, close }: { run: ProjectBackupRun; reload: () => Promise<unknown>; close: () => void }) {
  const [name, setName] = useState(`${run.projectName} (restored)`);
  const [pending, setPending] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    try {
      await api.restoreProjectBackup(run.id, name.trim());
      await reload();
      notify.success("Restore started.");
      close();
    } catch (error) { notify.error(error, "Could not start the restore"); }
    finally { setPending(false); }
  }
  return (
    <form onSubmit={submit} className="mt-2">
      <Stack gap={2}>
        <Field label="Name for the restored project" htmlFor={`restore-${run.id}`}
          hint="The archive is restored as a new project and is not started. The original project, if it still exists, is not changed.">
          <Input id={`restore-${run.id}`} value={name} maxLength={200} onChange={(event) => setName(event.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={pending || !name.trim()}>Restore</Button>
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={close}>Cancel</Button>
        </div>
      </Stack>
    </form>
  );
}

function RunHistory({ runs, reload, restoring }: { runs: ProjectBackupRun[]; reload: () => Promise<unknown>; restoring: boolean }) {
  const [retrying, setRetrying] = useState<string | null>(null);
  const [restoreOpen, setRestoreOpen] = useState<string | null>(null);
  async function retry(id: string) {
    setRetrying(id);
    try { await api.retryProjectBackupUpload(id); await reload(); }
    catch (error) { notify.error(error, "Could not retry the upload"); }
    finally { setRetrying(null); }
  }
  if (runs.length === 0) return <Hint>No project backups have run yet.</Hint>;
  return (
    <ul className="grid gap-2">
      {runs.map((run) => {
        const restorable = run.archiveState === "done" && (run.localAvailable || run.uploadState === "done");
        return (
          <li className="rounded border border-[var(--border)] p-3 text-sm" key={run.id}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <strong className="break-all">{run.projectName}</strong><span>{date(run.createdAt)}</span>
              <span>{run.archiveState === "done" && !run.localAvailable ? "Local copy expired" : archiveStatus[run.archiveState]}</span>
              {run.archiveState === "done" && <span>{uploadStatus[run.uploadState]}</span>}
              {run.localAvailable && <Button asChild variant="outline" size="sm"><a href={api.projectBackupDownloadUrl(run.id)} download><Download size={13} />Download</a></Button>}
              {run.localAvailable && (run.uploadState === "failed" || run.uploadState === "retrying") &&
                <Button variant="outline" size="sm" disabled={retrying === run.id} onClick={() => void retry(run.id)}>Retry upload</Button>}
              {restorable && restoreOpen !== run.id && <Button variant="outline" size="sm" disabled={restoring} onClick={() => setRestoreOpen(run.id)}>Restore as new project</Button>}
            </div>
            {run.archiveError && <div className="mt-2 text-[var(--danger)]">{run.archiveError}</div>}
            {run.uploadError && <div className="mt-2 text-[var(--danger)]">{run.uploadError}{run.uploadRetryAt ? ` Next retry ${date(run.uploadRetryAt)}.` : ""}</div>}
            {run.restoreState === "running" && <Hint>Restoring as {run.restoredName ?? "a new project"}…</Hint>}
            {run.restoreState === "done" && <Hint>Restored as {run.restoredName}. Deploy it from its project page when you are ready.</Hint>}
            {run.restoreState === "failed" && <div className="mt-2 text-[var(--danger)]">Restore failed: {run.restoreError}</div>}
            {restoreOpen === run.id && <RestoreForm run={run} reload={reload} close={() => setRestoreOpen(null)} />}
          </li>
        );
      })}
    </ul>
  );
}

/** Each project's own schedule, its archives, and restoring one of them as a new project. */
export function ProjectBackups({ configured }: { configured: boolean }) {
  const status = useQuery({ queryKey: ["backup", "scheduled", "project-backups"], queryFn: api.getProjectBackups, refetchInterval: 5_000 });
  const data = status.data;
  const busy = Boolean(data?.runs.some((run) => run.archiveState === "queued" || run.archiveState === "running"));
  const restoring = Boolean(data?.runs.some((run) => run.restoreState === "running"));
  return (
    <details className="rounded border border-border p-3">
      <summary className="cursor-pointer text-sm font-semibold">Project backups</summary>
      <div className="mt-3">
        <Stack gap={3}>
          <Prose>Back up a project on its own schedule, separate from the full backup. Each archive holds one project and its data, copied with the project's copy mode, and goes to B2 when automatic upload is on.</Prose>
          {status.error ? <Alert variant="destructive"><AlertDescription>{status.error.message}</AlertDescription></Alert>
            : !data ? <Loader className="spin" size={16} aria-label="Loading project backups" />
            : data.schedules.length === 0 ? <Hint>No projects yet.</Hint>
            : <ul className="grid gap-2">
              {data.schedules.map((schedule) => <ScheduleRow key={`${schedule.projectId}-${schedule.enabled}-${schedule.timeUtc}-${schedule.weekday ?? ""}-${schedule.keepCount}`}
                schedule={schedule} configured={configured} busy={busy} reload={status.refetch} />)}
            </ul>}
          {data && <>
            <h3 className="text-sm font-semibold">Project archives</h3>
            <RunHistory runs={data.runs} reload={status.refetch} restoring={restoring} />
          </>}
        </Stack>
      </div>
    </details>
  );
}
