import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Archive, CheckCircle2, Loader, TriangleAlert, Upload } from "lucide-react";
import { api, ApiError, sessionHeaders } from "../../api/client";
import type { RestorePreview, RestoreStatus } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Hint, Prose } from "../../components/ui/text";
import { formatBytes } from "../../lib/format";
import { notify } from "../../lib/notify";
import { withoutPwaReload } from "../../pwa";
import { ScheduledBackups } from "./ScheduledBackups";
import { BackupPassphrase } from "./BackupPassphrase";
import { BackupRestoreSources } from "./BackupRestoreSources";
import { ExternalBackupProviders } from "./ExternalBackupProviders";
import { BackupArchives, BackupOverview, useFullBackups } from "./BackupInventory";
import "./BackupSection.css";

/** Uploads with progress: a full backup can be gigabytes, so it goes as one streamed request rather than through memory. */
function upload(file: File, onProgress: (sent: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", "/api/backup/restore/upload");
    for (const [name, value] of Object.entries(sessionHeaders())) request.setRequestHeader(name, value);
    request.setRequestHeader("Content-Type", "application/octet-stream");
    request.upload.onprogress = (event) => onProgress(event.loaded);
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) { resolve(); return; }
      let message = request.status === 413
        ? "The server rejected the backup as too large. Update Stackport on this destination; if it is already updated, check the upload limit of any proxy in front of it."
        : "The upload failed";
      try { message = (JSON.parse(request.responseText) as { error?: string }).error ?? message; } catch { /* keep */ }
      reject(new Error(message));
    };
    request.onerror = () => reject(new Error("The upload was interrupted"));
    request.send(file);
  });
}

function BackupNow({ showArchives }: { showArchives: () => void }) {
  const backups = useFullBackups();
  const [passphrase, setPassphrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [starting, setStarting] = useState(false);
  const running = backups.data?.backups.some((backup) => backup.state === "running") ?? false;

  async function start(event: React.FormEvent) {
    event.preventDefault();
    setStarting(true);
    try {
      await api.startFullBackup(passphrase);
      setPassphrase("");
      setRepeat("");
      await backups.refetch();
      showArchives();
    } catch (error) { notify.error(error, "Couldn't start the backup"); }
    finally { setStarting(false); }
  }

  return (
    <section className="card mb-0!" aria-labelledby="backup-now-heading">
      <h2 id="backup-now-heading" className="card-title"><Archive size={13} />Create a full backup</h2>
      <Stack gap={4}>
        <Prose>Creates one encrypted archive with instance settings, secrets, project files, and supported volume data. Running projects keep running: each is copied from a snapshot, pausing it only for a moment at the end, unless its copy mode says otherwise.</Prose>
        {running ? <p role="status" className="text-sm">A full backup is running. Open Archives to follow its progress or cancel it.</p> : (
          <form className="grid gap-3" onSubmit={(event) => void start(event)}>
            <BackupPassphrase value={passphrase} onChange={setPassphrase} repeat={{ value: repeat, onChange: setRepeat }} />
            <div className="backup-actions">
              <Button type="submit" disabled={starting || passphrase.length < 12 || passphrase.length > 1024 || passphrase !== repeat}>
                {starting && <Loader size={13} className="spin" />} Create full backup
              </Button>
            </div>
          </form>
        )}
      </Stack>
    </section>
  );
}

function RestoreCard({ showProviders }: { showProviders: () => void }) {
  const confirm = useConfirm();
  const [status, setStatus] = useState<RestoreStatus | null>(null);
  const [offline, setOffline] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const [fileSize, setFileSize] = useState(0);
  const [stagedArchive, setStagedArchive] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState("");
  const [replacing, setReplacing] = useState(false);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const [passphrase, setPassphrase] = useState("");
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [mode, setMode] = useState<"recover" | "clone">("recover");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await api.getRestoreStatus();
      setStatus(next);
      if (next.plan || next.finish) setReplacing(false);
      setOffline(false);
    } catch { setOffline(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // While this instance is being replaced it stops answering, then comes back as the restored one: keep asking.
  const waiting = replacing || (!!status?.plan && (status.host.state === "running" || status.host.state === "none" || status.finish?.running === true || offline));
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => { void load(); }, 3000);
    return () => window.clearInterval(timer);
  }, [waiting, load]);

  async function stage(label: string, copy: () => Promise<unknown>) {
    setBusy(true);
    setRestoreError("");
    try {
      await withoutPwaReload(copy);
      setStagedArchive(label);
    } catch (error) {
      setRestoreError(error instanceof Error ? error.message : "Could not prepare the selected archive.");
    } finally {
      setSent(null);
      setBusy(false);
    }
  }

  async function verify() {
    if (busy || !passphrase) return;
    setBusy(true);
    setRestoreError("");
    try {
      setPreview(await withoutPwaReload(() => api.inspectRestore(passphrase)));
      setTyped("");
    } catch (error) {
      setRestoreError(error instanceof Error ? error.message : "Could not verify the archive.");
    } finally {
      setBusy(false);
    }
  }
  async function replace() {
    if (!preview || !passphrase || typed !== preview.confirmName || busy) return;
    if (!(await confirm({ title: `Replace ${preview.confirmName}?`, description: preview.configurationOnly
      ? "This restores the instance configuration and administrator credentials. The archive does not supply workload data. Stackport restarts and keeps a copy of the current database."
      : `This instance's settings, secrets and password are replaced by ${preview.source.instance.name}'s, and its ${preview.projects.length} project${preview.projects.length === 1 ? "" : "s"} are brought back. Stackport restarts. The current database is kept on the host.`, confirmLabel: mode === "clone" ? "Replace with clone" : "Recover this instance", destructive: true }))) return;
    setBusy(true);
    setRestoreError("");
    try { await withoutPwaReload(async () => {
      await api.confirmRestore({ previewId: preview.previewId, passphrase, mode, confirm: typed });
      setReplacing(true);
      setPreview(null);
      setStagedArchive(null);
      setPassphrase("");
      await load();
    }); }
    catch (err) {
      if (err instanceof ApiError && err.code === "stale-preview") { setPreview(null); setTyped(""); await load(); }
      setRestoreError(err instanceof Error ? err.message : "Could not start the restore.");
    } finally { setBusy(false); }
  }
  async function bringBack() {
    setBusy(true);
    try { await api.finishRestoreProjects(passphrase); await load(); } catch (err) { notify.error(err, "Couldn't restore the projects"); } finally { setBusy(false); }
  }
  async function cancel() {
    if (!(await confirm({ title: "Cancel this restore?", description: "The uploaded backup is removed from this instance.", confirmLabel: "Cancel restore", destructive: true }))) return;
    setBusy(true);
    try {
      await api.cancelRestore();
      setPreview(null);
      setSent(null);
      setStagedArchive(null);
      setPassphrase("");
      setTyped("");
      setMode("recover");
      setRestoreError("");
      await load();
    } catch (error) { notify.error(error, "Could not cancel the restore"); }
    finally { setBusy(false); }
  }

  const plan = status?.plan ?? null;
  const finish = status?.finish ?? null;
  const hostDone = !!plan && !offline && status?.host.state === "done";
  const hostFailed = status?.host.state === "failed";
  const step = preview ? "Review the recovery plan" : stagedArchive || status?.preview ? "Unlock the selected archive" : "Choose an archive";

  useEffect(() => { stepHeading.current?.focus(); }, [step]);

  return (
    <div className="card mb-0!">
      <div className="card-title"><Upload size={13} />Restore backup</div>
      <Stack gap={4}>
        {!plan && !finish && !replacing ? (
          <>
            <h3 ref={stepHeading} tabIndex={-1} className="text-sm font-semibold outline-none">{step}</h3>
            {!status ? (
              offline ? <div className="backup-actions">
                <Alert variant="destructive"><AlertDescription>Could not read the restore status.</AlertDescription></Alert>
                <Button type="button" variant="outline" onClick={() => void load()}>Retry</Button>
              </div> : <p role="status" className="text-sm">Loading restore status…</p>
            ) : !preview && !(stagedArchive || status.preview) ? (
              <Stack gap={3}>
                <Prose>Choose an encrypted .spbackup file, a backup stored on this instance, or an offsite archive.</Prose>
                <BackupRestoreSources busy={busy} stage={stage} showProviders={showProviders}
                  upload={(file) => { setFileSize(file.size); setSent(0); return upload(file, setSent); }} />
                {sent !== null && <p role="status" className="text-sm">Uploaded {formatBytes(sent)} of {formatBytes(fileSize)}</p>}
                {busy && <p role="status" className="text-sm">Preparing the selected archive…</p>}
                {restoreError && <Alert variant="destructive"><AlertDescription>{restoreError}</AlertDescription></Alert>}
              </Stack>
            ) : !preview ? (
              <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void verify(); }}>
                <Hint>Selected archive <strong className="break-all">{stagedArchive ?? "Backup staged on this instance"}</strong></Hint>
                <BackupPassphrase value={passphrase} onChange={setPassphrase} />
                {restoreError && <Alert variant="destructive"><AlertDescription>{restoreError}</AlertDescription></Alert>}
                <div className="backup-actions">
                  <Button type="submit" disabled={busy || !passphrase}>
                    {busy && <Loader size={13} className="spin" />} {busy ? "Verifying archive…" : "Unlock and verify"}
                  </Button>
                  <Button type="button" variant="outline" disabled={busy} onClick={() => void cancel()}>Choose another backup</Button>
                </div>
              </form>
            ) : (
              <Stack gap={3}>
                <div className="text-sm break-words">
                  From <strong>{preview.source.instance.name}</strong>, made {new Date(preview.source.createdAt).toLocaleString()} (Stackport {preview.source.stackportVersion}).
                </div>
                {preview.findings.map((finding, index) => <Alert key={index} variant={finding.level === "error" ? "destructive" : "default"}><TriangleAlert size={14} /><AlertDescription>{finding.message}</AlertDescription></Alert>)}
                {preview.configurationOnly ? <Hint>This archive contains instance configuration. Workload data needs its own backup.</Hint> : <div>
                  <div className="mb-1 text-xs font-medium">{preview.projects.length} project{preview.projects.length === 1 ? "" : "s"} in this archive</div>
                  <ul className="break-words text-xs text-[var(--dim)]">
                    {preview.projects.map((project) => <li key={project.id}>{project.name} · {formatBytes(project.size)}{project.hostnames.length ? `, ${project.hostnames.join(", ")}` : ""}{project.wasRunning ? ", was running" : ", was stopped"}</li>)}
                  </ul>
                </div>}
                <fieldset disabled={busy} className="grid min-w-0 gap-2">
                  <legend className="mb-2 text-sm font-semibold">Recovery mode</legend>
                  <label className="flex items-start gap-3 rounded border border-border p-3 text-sm">
                    <input type="radio" name="restore-mode" value="recover" checked={mode === "recover"} onChange={() => setMode("recover")} />
                    <span><strong>Recover the same instance</strong><br />Keeps the backup's instance identity. Starts recovered projects that were running.</span>
                  </label>
                  <label className="flex items-start gap-3 rounded border border-border p-3 text-sm">
                    <input type="radio" name="restore-mode" value="clone" checked={mode === "clone"} onChange={() => setMode("clone")} />
                    <span><strong>Clone as a new instance</strong><br />Creates a new identity, disables automation, and keeps recovered projects paused.</span>
                  </label>
                </fieldset>
                <Alert><TriangleAlert size={14} /><AlertDescription>
                  <strong>Settings, secrets and the administrator password on {preview.current.name ?? "this instance"} will be replaced.</strong> Stackport keeps the previous database on the host.
                  {preview.notCarried.length > 0 && ` The archive excludes ${preview.notCarried.join(", ")}.`}
                </AlertDescription></Alert>
                <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void replace(); }}>
                  <Field label={`Type ${preview.confirmName} to confirm`} htmlFor="restore-confirm">
                    <Input id="restore-confirm" value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" />
                  </Field>
                  {restoreError && <Alert variant="destructive"><AlertDescription>{restoreError}</AlertDescription></Alert>}
                  <div className="backup-actions">
                    <Button type="submit" variant="destructive" disabled={busy || typed !== preview.confirmName || !passphrase}>
                      {busy && <Loader size={13} className="spin" />} Replace this instance
                    </Button>
                    <Button type="button" variant="outline" disabled={busy} onClick={() => void cancel()}>Discard staged backup</Button>
                  </div>
                </form>
              </Stack>
            )}
          </>
        ) : (
          <Stack gap={3}>
            <div className="text-sm">{plan ? <>Restoring <strong>{plan.source.name}</strong> ({plan.mode}).</> : "The projects of the restored backup."}</div>
            {status?.host.state === "running" || replacing || offline ? (
              <Alert><Loader size={14} className="spin" /><AlertDescription>Replacing this instance. Stackport stops and starts again, and the page reconnects by itself; you will sign in with the backup's administrator password.</AlertDescription></Alert>
            ) : hostFailed ? (
              <Alert variant="destructive"><TriangleAlert size={14} /><AlertDescription>The host restore failed.<pre className="mt-2 max-h-60 overflow-auto text-xs">{status?.host.output}</pre>
                <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => void cancel()}>Discard the backup</Button></AlertDescription></Alert>
            ) : null}
            {plan && !plan.configurationOnly && hostDone && !finish?.running && (
              <div className="grid gap-3">
                <Alert><CheckCircle2 size={14} /><AlertDescription>{finish ? "Some projects or routes need another attempt. Verified imports are kept, and completed projects are skipped." : <>The instance is restored. Its {plan.projects.length} project{plan.projects.length === 1 ? "" : "s"} still need to be brought back; their data is read from the uploaded backup, which needs the passphrase once more.</>}</AlertDescription></Alert>
                <BackupPassphrase value={passphrase} onChange={setPassphrase} />
                <div className="backup-actions"><Button type="button" disabled={busy || !passphrase} onClick={() => void bringBack()}>{busy && <Loader size={13} className="spin" />}Bring the projects back</Button>
                <Button type="button" variant="outline" onClick={() => void cancel()}>Skip the projects</Button></div>
              </div>
            )}
            {finish && (
              <ul className="grid gap-2 text-sm">
                {finish.outcomes.map((outcome) => (
                  <li key={outcome.id} className="flex flex-wrap items-center gap-2">
                    {outcome.state === "done" ? <CheckCircle2 size={14} /> : outcome.state === "failed" ? <TriangleAlert size={14} /> : <Loader size={14} className={outcome.state === "waiting" ? "" : "spin"} />}
                    <span className="font-medium">{outcome.name}</span><span className="text-xs text-[var(--dim)]">{outcome.state}</span>
                    {outcome.message && <span className="text-xs text-[var(--dim)]">{outcome.message}</span>}
                  </li>
                ))}
                {finish.finished && finish.outcomes.some((o) => o.state === "failed") && <Hint>A project that failed keeps its backup here: fix the cause and bring the projects back again.</Hint>}
              </ul>
            )}
            {!plan && finish?.finished && <div><Hint>Restore completed.</Hint><Button type="button" variant="outline" size="sm"
              onClick={() => void api.cancelRestore().then(() => { setPassphrase(""); setStagedArchive(null); setSent(null); return load(); }).catch((error) => notify.error(error, "Could not reset restore"))}>Restore another backup</Button></div>}
          </Stack>
        )}
      </Stack>
    </div>
  );
}

const backupViews = [
  { id: "overview", label: "Overview" },
  { id: "schedules", label: "Schedules" },
  { id: "destinations", label: "Destinations" },
  { id: "archives", label: "Archives" },
] as const;

export default function BackupSection() {
  const [params, setParams] = useSearchParams();
  const requested = params.get("backupTab");
  const view = requested === "automatic" ? "schedules" : requested === "external" ? "destinations" : requested ?? "overview";

  function viewHref(next: string) {
    const search = new URLSearchParams(params);
    if (next === "overview") search.delete("backupTab");
    else search.set("backupTab", next);
    return { search: search.toString() };
  }

  const show = (next: string) => setParams(viewHref(next).search);

  return (
    <div className="backup-workspace">
      <div className="backup-actions">
        <Button asChild variant={view === "manual" ? "outline" : "default"}>
          <Link to={viewHref("manual")} aria-current={view === "manual" ? "page" : undefined}><Archive size={14} />Back up now</Link>
        </Button>
        <Button asChild variant="outline">
          <Link to={viewHref("restore")} aria-current={view === "restore" ? "page" : undefined}><Upload size={14} />Restore</Link>
        </Button>
      </div>
      <nav aria-label="Backup sections">
        {backupViews.map(({ id, label }) => (
          <Link to={viewHref(id)} key={id} aria-current={view === id ? "page" : undefined}>{label}</Link>
        ))}
      </nav>
      {view === "schedules" ? <ScheduledBackups />
        : view === "destinations" ? <ExternalBackupProviders />
          : view === "archives" ? <BackupArchives />
            : view === "manual" ? <BackupNow showArchives={() => show("archives")} />
              : view === "restore" ? <RestoreCard showProviders={() => show("destinations")} />
                : <BackupOverview />}
    </div>
  );
}
