import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, CheckCircle2, Loader, TriangleAlert } from "lucide-react";
import { api, ApiError, sessionHeaders } from "../../../api/client";
import type { RestorePreview, RestoreStatus } from "../../../api/types";
import { useConfirm } from "../../../components/ConfirmDialog";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Stack } from "../../../components/ui/stack";
import { Hint, Prose } from "../../../components/ui/text";
import { formatBytes } from "../../../lib/format";
import { notify } from "../../../lib/notify";
import { withoutPwaReload } from "../../../pwa";
import { PassphraseFields } from "./Passphrase";
import { RestoreSources } from "./RestoreSources";
import styles from "./Backups.module.scss";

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

/** Replaces this server with what a backup holds: choose it, unlock it, check it, then replace. */
export function Restore({ connectDestination }: { connectDestination: () => void }) {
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
      ? "The settings and the administrator password come back. The data of the projects is not in this backup. Stackport restarts and keeps a copy of the current database."
      : `This server's settings, secrets and password are replaced by ${preview.source.instance.name}'s, and its ${preview.projects.length} project${preview.projects.length === 1 ? "" : "s"} are brought back. Stackport restarts. The current database is kept on the host.`, confirmLabel: mode === "clone" ? "Replace with the copy" : "Replace this server", destructive: true }))) return;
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
    if (!(await confirm({ title: "Cancel this restore?", description: "The chosen backup is removed from the restore area.", confirmLabel: "Cancel restore", destructive: true }))) return;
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
  const step = preview ? "3. Check what it brings back" : stagedArchive || status?.preview ? "2. Unlock it" : "1. Choose a backup";

  useEffect(() => { stepHeading.current?.focus(); }, [step]);

  return (
    <div className={styles.page}>
      <div className={styles.section}><Link className="ext-link inline-flex items-center gap-2 justify-self-start" to="/server/backups"><ArrowLeft size={15} />Backups</Link><header><h2>Restore this server</h2></header></div>
      <div className={styles.restore}>
      <Stack gap={4}>
        {!plan && !finish && !replacing ? (
          <>
            <h3 ref={stepHeading} tabIndex={-1} className="text-[15px] font-semibold outline-none">{step}</h3>
            {!status ? (
              offline ? <div className={styles.actions}>
                <Alert variant="destructive"><AlertDescription>The state of the restore could not be read.</AlertDescription></Alert>
                <Button type="button" variant="outline" onClick={() => void load()}>Retry</Button>
              </div> : <p role="status" className="text-sm">Loading…</p>
            ) : !preview && !(stagedArchive || status.preview) ? (
              <Stack gap={3}>
                <Prose>Everything on this server is replaced by what the backup holds. Nothing changes until you confirm in step 3. To bring back a single project, use Restore on its archive instead.</Prose>
                <RestoreSources busy={busy} stage={stage} connectDestination={connectDestination}
                  upload={(file) => { setFileSize(file.size); setSent(0); return upload(file, setSent); }} />
                {sent !== null && <p role="status" className="text-sm">Uploaded {formatBytes(sent)} of {formatBytes(fileSize)}</p>}
                {busy && <p role="status" className="text-sm">Preparing the backup…</p>}
                {restoreError && <Alert variant="destructive"><AlertDescription>{restoreError}</AlertDescription></Alert>}
              </Stack>
            ) : !preview ? (
              <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void verify(); }}>
                <Hint>Backup: <strong className="break-all">{stagedArchive ?? "the one chosen earlier"}</strong></Hint>
                <PassphraseFields value={passphrase} onChange={setPassphrase} />
                {restoreError && <Alert variant="destructive"><AlertDescription>{restoreError}</AlertDescription></Alert>}
                <div className={styles.actions}>
                  <Button type="submit" disabled={busy || !passphrase}>
                    {busy && <Loader size={13} className="spin" />} {busy ? "Checking the backup…" : "Unlock"}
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
                {preview.configurationOnly ? <Hint>This backup holds settings only. The data of the projects is not in it.</Hint> : <div>
                  <div className="mb-1 text-sm font-medium">{preview.projects.length} project{preview.projects.length === 1 ? "" : "s"} in this backup</div>
                  <ul className="break-words text-sm text-[var(--dim)]">
                    {preview.projects.map((project) => <li key={project.id}>{project.name} · {formatBytes(project.size)}{project.hostnames.length ? `, ${project.hostnames.join(", ")}` : ""}{project.wasRunning ? ", was running" : ", was stopped"}</li>)}
                  </ul>
                </div>}
                <fieldset disabled={busy} className="grid min-w-0 gap-2">
                  <legend className="mb-2 text-sm font-semibold">What this server becomes</legend>
                  <label className="flex items-start gap-3 rounded border border-border p-3 text-sm">
                    <input type="radio" name="restore-mode" value="recover" checked={mode === "recover"} onChange={() => setMode("recover")} />
                    <span><strong>The same server again</strong><br />Use this after a loss. Projects that were running start again.</span>
                  </label>
                  <label className="flex items-start gap-3 rounded border border-border p-3 text-sm">
                    <input type="radio" name="restore-mode" value="clone" checked={mode === "clone"} onChange={() => setMode("clone")} />
                    <span><strong>A copy with a new identity</strong><br />Use this while the original still runs. Automatic deploys are off and projects stay paused.</span>
                  </label>
                </fieldset>
                <Alert><TriangleAlert size={14} /><AlertDescription>
                  <strong>Settings, secrets and the administrator password on {preview.current.name ?? "this server"} will be replaced.</strong> The current database is kept on the server.
                  {preview.notCarried.length > 0 && ` The backup leaves out ${preview.notCarried.join(", ")}.`}
                </AlertDescription></Alert>
                <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void replace(); }}>
                  <Field label={`Type ${preview.confirmName} to confirm`} htmlFor="restore-confirm">
                    <Input id="restore-confirm" value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" />
                  </Field>
                  {restoreError && <Alert variant="destructive"><AlertDescription>{restoreError}</AlertDescription></Alert>}
                  <div className={styles.actions}>
                    <Button type="submit" variant="destructive" disabled={busy || typed !== preview.confirmName || !passphrase}>
                      {busy && <Loader size={13} className="spin" />} Replace this server
                    </Button>
                    <Button type="button" variant="outline" disabled={busy} onClick={() => void cancel()}>Discard this backup</Button>
                  </div>
                </form>
              </Stack>
            )}
          </>
        ) : (
          <Stack gap={3}>
            <div className="text-sm">{plan ? <>Restoring <strong>{plan.source.name}</strong> ({plan.mode}).</> : "The projects of the restored backup."}</div>
            {status?.host.state === "running" || replacing || offline ? (
              <Alert><Loader size={14} className="spin" /><AlertDescription>Replacing this server. Stackport stops and starts again, and the page reconnects by itself; you will sign in with the backup's administrator password.</AlertDescription></Alert>
            ) : hostFailed ? (
              <Alert variant="destructive"><TriangleAlert size={14} /><AlertDescription>The restore failed on the server.<pre className="mt-2 max-h-60 overflow-auto text-[13px]">{status?.host.output}</pre>
                <Button type="button" variant="outline" className="mt-2" onClick={() => void cancel()}>Discard the backup</Button></AlertDescription></Alert>
            ) : null}
            {plan && !plan.configurationOnly && hostDone && !finish?.running && (
              <div className="grid gap-3">
                <Alert><CheckCircle2 size={14} /><AlertDescription>{finish ? "Some projects or routes need another attempt. Verified imports are kept, and completed projects are skipped." : <>This server is restored. Its {plan.projects.length} project{plan.projects.length === 1 ? "" : "s"} still need to be brought back; their data is read from the uploaded backup, which needs the passphrase once more.</>}</AlertDescription></Alert>
                <PassphraseFields value={passphrase} onChange={setPassphrase} />
                <div className={styles.actions}><Button type="button" disabled={busy || !passphrase} onClick={() => void bringBack()}>{busy && <Loader size={13} className="spin" />}Bring the projects back</Button>
                <Button type="button" variant="outline" onClick={() => void cancel()}>Skip the projects</Button></div>
              </div>
            )}
            {finish && (
              <ul className="grid gap-2 text-sm">
                {finish.outcomes.map((outcome) => (
                  <li key={outcome.id} className="flex flex-wrap items-center gap-2">
                    {outcome.state === "done" ? <CheckCircle2 size={14} /> : outcome.state === "failed" ? <TriangleAlert size={14} /> : <Loader size={14} className={outcome.state === "waiting" ? "" : "spin"} />}
                    <span className="font-medium">{outcome.name}</span><span className="text-[13px] text-[var(--dim)]">{outcome.state}</span>
                    {outcome.message && <span className="text-[13px] text-[var(--dim)]">{outcome.message}</span>}
                  </li>
                ))}
                {finish.finished && finish.outcomes.some((o) => o.state === "failed") && <Hint>A project that failed keeps its backup here: fix the cause and bring the projects back again.</Hint>}
              </ul>
            )}
            {!plan && finish?.finished && <div><Hint>Restore completed.</Hint><Button type="button" variant="outline"
              onClick={() => void api.cancelRestore().then(() => { setPassphrase(""); setStagedArchive(null); setSent(null); return load(); }).catch((error) => notify.error(error, "Could not reset restore"))}>Restore another backup</Button></div>}
          </Stack>
        )}
      </Stack>
      </div>
    </div>
  );
}
