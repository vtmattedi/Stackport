import { useQuery } from "@tanstack/react-query";
import { Download, Trash2, TriangleAlert } from "lucide-react";
import { api } from "../../api/client";
import { useConfirm } from "../../components/ConfirmDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Stack } from "../../components/ui/stack";
import { Hint } from "../../components/ui/text";
import { formatBytes } from "../../lib/format";
import { notify } from "../../lib/notify";
import { B2_PROVIDER } from "./ExternalBackupProviders";
import { ExternalBackupArchives } from "./ExternalBackupArchives";
import { ScheduledBackupHistory } from "./ScheduledBackups";

const formatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

const date = (value: number | string | null) => value == null ? "None yet" : formatter.format(new Date(value));
const scopeLabel = { configuration: "Configuration", full: "Full instance" };

export function useFullBackups() {
  return useQuery({
    queryKey: ["backup", "full"],
    queryFn: api.getFullBackups,
    refetchInterval: (query) => query.state.data?.backups.some((backup) => backup.state === "running") ? 2_000 : false,
  });
}

export function BackupOverview() {
  const status = useQuery({ queryKey: ["backup", "scheduled"], queryFn: api.getScheduledBackups, refetchInterval: 5_000 });
  const manual = useFullBackups();
  const restore = useQuery({ queryKey: ["backup", "restore-status"], queryFn: api.getRestoreStatus, retry: false });
  if (status.isPending) return <p role="status">Loading backup status…</p>;
  if (!status.data) return <Alert variant="destructive"><AlertDescription>{status.error.message}</AlertDescription></Alert>;

  const { settings, latest, runs, recoveringProjects } = status.data;
  const lastManualBackup = manual.data?.backups.find((backup) => backup.state === "done" && backup.file);
  const manualCreated = lastManualBackup ? Date.parse(lastManualBackup.createdAt) : 0;
  const hasLocal = latest.some((entry) => entry.localAt !== null) || !!lastManualBackup;
  const hasOffsite = latest.some((entry) => entry.uploadedAt !== null);
  const restoreState = restore.isPending ? "Checking restore status…"
    : restore.isError ? "Restore status is unavailable."
      : restore.data?.plan ? "Restore in progress"
    : restore.data?.preview ? "Archive staged for verification"
      : hasLocal ? "Local archive available. Use its passphrase or recovery key."
        : settings.b2 ? "Browse the offsite destination or choose a local file."
          : "Choose an encrypted backup file to restore.";
  const lastFailure = runs.find((run) => run.archiveState === "failed" || run.archiveState === "missed" || run.uploadState === "failed");

  return (
    <Stack gap={3}>
      <section className="card mb-0!" aria-label="Backup status">
        <div className="card-title">Last verified backups</div>
        <div className="grid gap-4 sm:grid-cols-2">
          {settings.schedules.map((schedule) => {
            const copies = latest.find((entry) => entry.scope === schedule.scope);
            const localAt = schedule.scope === "full" ? Math.max(copies?.localAt ?? 0, manualCreated) || null : copies?.localAt ?? null;
            return <div key={schedule.scope}>
              <h3 className="mb-2 text-sm font-semibold">{scopeLabel[schedule.scope]}</h3>
              <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1 text-sm">
                <dt className="text-[var(--dim)]">On this instance</dt><dd>{date(localAt)}</dd>
                <dt className="text-[var(--dim)]">Last B2 upload</dt><dd>{date(copies?.uploadedAt ?? null)}</dd>
                <dt className="text-[var(--dim)]">Next run</dt>
                <dd>{!schedule.enabled ? "Schedule disabled" : schedule.nextRun === null ? "Awaiting schedule" : `${date(schedule.nextRun)} (${formatter.resolvedOptions().timeZone})`}</dd>
              </dl>
            </div>;
          })}
        </div>
        {manual.error && <p className="mt-2 text-sm text-[var(--danger)]">Manual backup history is temporarily unavailable.</p>}
      </section>
      <section className="card mb-0!" aria-label="Recovery readiness">
        <div className="card-title">Copy locations and recovery</div>
        <Stack gap={2}>
          <Hint>{settings.b2?.enabled ? "Verified scheduled backups are copied to Backblaze B2."
            : settings.b2 ? "Backblaze B2 is connected. Scheduled uploads are off."
              : hasOffsite ? "Recent history includes a B2 upload. Reconnect the destination to browse its backups."
                : "Scheduled backups are stored on this instance."}</Hint>
          <p className="text-sm">{restoreState}</p>
          {!settings.passphraseConfigured && <Hint>Set an archive passphrase under Schedules to enable automatic backups.</Hint>}
          {recoveringProjects && <Alert variant="destructive"><TriangleAlert size={14} /><AlertDescription>Stackport is giving back projects a backup paused or stopped.</AlertDescription></Alert>}
          {lastFailure && <Alert><TriangleAlert size={14} /><AlertDescription>{scopeLabel[lastFailure.scope]} backup on {date(lastFailure.createdAt)} reported {lastFailure.archiveState === "missed" ? "a missed window" : lastFailure.archiveState === "failed" ? "an archive failure" : "an upload failure"}. See Archives for details.</AlertDescription></Alert>}
        </Stack>
      </section>
    </Stack>
  );
}

export function BackupArchives() {
  const status = useQuery({ queryKey: ["backup", "scheduled"], queryFn: api.getScheduledBackups, refetchInterval: 5_000 });
  const manual = useFullBackups();
  const confirm = useConfirm();
  const connection = status.data?.settings.b2;

  async function remove(id: string) {
    if (!(await confirm({ title: "Delete this backup?", description: "Deletes the archive file from this instance.", confirmLabel: "Delete backup", destructive: true }))) return;
    try { await api.deleteFullBackup(id); await manual.refetch(); }
    catch (error) { notify.error(error, "Couldn't delete the backup"); }
  }

  async function cancel(id: string) {
    try { await api.cancelFullBackup(id); notify.success("Cancellation requested."); await manual.refetch(); }
    catch (error) { notify.error(error, "Couldn't cancel the backup"); }
  }

  return <Stack gap={3}>
    <section className="card mb-0!" aria-labelledby="manual-archives">
      <h2 id="manual-archives" className="card-title">Manual backups</h2>
      {manual.error ? <Alert variant="destructive"><AlertDescription>{manual.error.message}</AlertDescription></Alert>
        : manual.isPending ? <Hint>Loading manual backups…</Hint>
          : manual.data.backups.length === 0 ? <Hint>No manual backups yet.</Hint> : (
            <ul className="grid gap-3">
              {manual.data.backups.map((backup) => (
                <li key={backup.id} className="rounded border border-border p-3">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <strong>{date(backup.createdAt)}</strong>
                    <span>{backup.state === "running" ? "Creating archive" : backup.state === "done" ? "Ready" : "Failed"}</span>
                    {backup.size !== null && <span className="muted-text">{formatBytes(backup.size)}</span>}
                    <span className="flex-1" />
                    {backup.state === "done" && backup.file && <Button asChild variant="outline" size="sm"><a href={api.fullBackupDownloadUrl(backup.id)} download><Download size={13} />Download</a></Button>}
                    {backup.state === "running"
                      ? <Button type="button" variant="outline" size="sm" onClick={() => void cancel(backup.id)}>Cancel backup</Button>
                      : <Button type="button" variant="ghost" size="sm" onClick={() => void remove(backup.id)}><Trash2 size={13} />Delete backup</Button>}
                  </div>
                  {backup.error && <Alert variant="destructive" className="mt-2"><AlertDescription>{backup.error}</AlertDescription></Alert>}
                  {backup.warning && <Alert className="mt-2"><TriangleAlert size={14} /><AlertDescription>{backup.warning}</AlertDescription></Alert>}
                  {backup.steps.length > 0 && <details className="mt-2 text-xs">
                    <summary className="cursor-pointer">Archive log</summary>
                    <ol className="mt-1 list-decimal pl-5 text-[var(--dim)]">{backup.steps.map((step, index) => <li key={index}>{step.text}</li>)}</ol>
                  </details>}
                </li>
              ))}
            </ul>
          )}
    </section>
    <section className="card mb-0!" aria-labelledby="scheduled-archives">
      <h2 id="scheduled-archives" className="card-title">Scheduled backup history</h2>
      {status.error ? <Alert variant="destructive"><AlertDescription>{status.error.message}</AlertDescription></Alert>
        : status.data ? <ScheduledBackupHistory runs={status.data.runs} reload={status.refetch} /> : <Hint>Loading scheduled backups…</Hint>}
    </section>
    <section className="card mb-0!" aria-labelledby="offsite-archives">
      <h2 id="offsite-archives" className="card-title">Offsite archives</h2>
      {connection ? <ExternalBackupArchives key={connection.revision} provider={B2_PROVIDER} revision={connection.revision} refreshConnection={status.refetch}
        location={`Backblaze B2 · ${[connection.bucket, connection.prefix].filter(Boolean).join("/")}`} />
        : <Hint>{status.isPending ? "Loading the offsite destination…" : "Connect Backblaze B2 under Destinations to list its archives."}</Hint>}
    </section>
  </Stack>;
}
