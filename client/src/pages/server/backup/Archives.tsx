import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Cloud, Download, Loader, MoreHorizontal, RotateCcw, Trash2, Upload, X } from "lucide-react";
import { api } from "../../../api/client";
import type { BackupScheduleSettings, FullBackupView, ProjectBackupRun, ScheduledBackupRun } from "../../../api/types";
import { useConfirm } from "../../../components/ConfirmDialog";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Menu, MenuItem, MenuSeparator } from "../../../components/ui/menu";
import { Panel } from "../../../components/ui/panel";
import { Segmented } from "../../../components/ui/segmented";
import { type BackupArchive, backupArchives } from "../../../lib/backups";
import { formatBytes, formatShortDateTime, formatTimeAgo } from "../../../lib/format";
import { notify } from "../../../lib/notify";
import { B2_PROVIDER } from "./Destination";
import { OffsiteArchives } from "./OffsiteArchives";
import styles from "./Backups.module.scss";

const FIRST = 15;
type Filter = "all" | "server" | "projects";

/** A link rather than a page change, so an error does not replace the app. */
function download(href: string) {
  const link = document.createElement("a");
  link.href = href;
  link.download = "";
  document.body.append(link);
  link.click();
  link.remove();
}

/** Every backup made here, whichever way it started, and what can be done with it. */
export function Archives({ manual, server, projects, destination, loading, error, reload }: {
  manual: FullBackupView[]; server: ScheduledBackupRun[]; projects: ProjectBackupRun[]; destination: BackupScheduleSettings["b2"];
  loading: boolean; error?: string; reload: () => Promise<unknown>;
}) {
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<Filter>("all");
  const [all, setAll] = useState(false);
  const [offsite, setOffsite] = useState(false);
  const [restoring, setRestoring] = useState<ProjectBackupRun | null>(null);
  const [busy, setBusy] = useState("");
  const archives = backupArchives(manual, server, projects);
  const matching = archives.filter(({ kind }) => filter === "all" || (filter === "projects") === (kind === "project"));
  const shown = all ? matching : matching.slice(0, FIRST);

  async function act(archive: BackupArchive, failed: string, work: () => Promise<unknown>) {
    setBusy(archive.key);
    try { await work(); await reload(); }
    catch (failure) { notify.error(failure, failed); }
    finally { setBusy(""); }
  }
  async function remove(archive: BackupArchive) {
    if (await confirm({ title: "Delete this backup?", description: `The backup of ${formatShortDateTime(new Date(archive.at).toISOString())} is deleted from this server.`, confirmLabel: "Delete backup", destructive: true }))
      await act(archive, "The backup was not deleted", () => api.deleteFullBackup(archive.id));
  }
  const restoreServer = (archive: BackupArchive) => act(archive, "The backup could not be used", async () => {
    await api.selectLocalBackup({ id: archive.id, kind: archive.kind === "manual" ? "manual" : "scheduled", scope: archive.title === "Everything" ? "full" : "configuration", size: archive.size, createdAt: archive.at });
    navigate("?backupTab=restore");
  });
  const url = ({ kind, id }: BackupArchive) => kind === "manual" ? api.fullBackupDownloadUrl(id) : kind === "server" ? api.scheduledBackupDownloadUrl(id) : api.projectBackupDownloadUrl(id);

  return (
    <section className={styles.section} aria-labelledby="backup-archives">
      <header>
        <h2 id="backup-archives">Archives</h2>
        <div className={styles.actions}>
          {projects.length > 0 && <Segmented label="Show" value={filter} onChange={setFilter} options={[{ value: "all", label: "All" }, { value: "server", label: "Server" }, { value: "projects", label: "Projects" }]} />}
          {destination && <Button type="button" variant="outline" onClick={() => setOffsite(true)}><Cloud size={15} />In Backblaze</Button>}
        </div>
      </header>
      {error && <p role="alert" className="text-sm text-destructive">Backups made by hand could not be read: {error}</p>}
      {shown.length === 0 ? <div className={styles.list}><p className={styles.empty}>{loading ? "Loading…" : "No backups yet."}</p></div> : (
        <ul className={styles.list}>{shown.map((archive) => {
          const { run } = archive;
          const running = archive.manual?.state === "running";
          const restorable = !!run && run.archiveState === "done" && (run.localAvailable || run.uploadState === "done");
          const removable = archive.kind === "manual" && !running;
          const log = archive.manual?.steps ?? [];
          return (
            <li key={archive.key} className={styles.row}>
              <span>{archive.title}{archive.kind === "manual" && <small>Made by hand</small>}{run?.restoreState === "running" && <small>Restoring as {run.restoredName ?? "a new project"}…</small>}
                {run?.restoreState === "done" && <small>Restored as {run.restoredProjectId ? <Link className="ext-link" to={`/instances/${run.restoredProjectId}`}>{run.restoredName}</Link> : run.restoredName}</small>}</span>
              <span title={new Date(archive.at).toLocaleString()}>{formatShortDateTime(new Date(archive.at).toISOString())}<small>{formatTimeAgo(new Date(archive.at).toISOString())}{archive.size !== null && `, ${formatBytes(archive.size)}`}</small></span>
              <span className={styles.state} data-tone={archive.tone}>{archive.state}</span>
              <span className={styles.tools}>
                {busy === archive.key && <Loader size={15} className="spin" aria-label="Working" />}
                {running && <Button type="button" variant="outline" size="sm" onClick={() => void act(archive, "The backup was not canceled", () => api.cancelFullBackup(archive.id))}><X size={14} />Cancel</Button>}
                {(archive.local || restorable || removable || archive.canRetryUpload) && (
                  <Menu label="Backup actions" trigger={<Button type="button" variant="ghost" size="icon" aria-label={`Actions for ${archive.title}, ${formatShortDateTime(new Date(archive.at).toISOString())}`}><MoreHorizontal size={17} /></Button>}>
                      {archive.local && <MenuItem onSelect={() => download(url(archive))}><Download size={15} />Download</MenuItem>}
                      {restorable && <MenuItem disabled={projects.some(({ restoreState }) => restoreState === "running")} onSelect={() => setRestoring(run)}><RotateCcw size={15} />Restore as a new project</MenuItem>}
                      {archive.local && archive.kind !== "project" && <MenuItem onSelect={() => void restoreServer(archive)}><RotateCcw size={15} />Restore this server from it</MenuItem>}
                      {archive.canRetryUpload && <MenuItem onSelect={() => void act(archive, "The upload did not start", () => archive.kind === "project" ? api.retryProjectBackupUpload(archive.id) : api.retryBackupUpload(archive.id))}><Upload size={15} />Upload again</MenuItem>}
                      {removable && <><MenuSeparator /><MenuItem danger onSelect={() => void remove(archive)}><Trash2 size={15} />Delete</MenuItem></>}
                  </Menu>
                )}
              </span>
              {(archive.problems.length > 0 || running) && <div className={styles.problems} data-tone={archive.tone === "ok" ? "warn" : archive.tone}>
                {archive.problems.map((problem) => <p key={problem}>{problem}</p>)}
                {log.length > 0 && (running ? log[log.length - 1]!.text : <details><summary>Details</summary><ol className="list-decimal pl-5">{log.map((step, index) => <li key={index}>{step.text}</li>)}</ol></details>)}
              </div>}
            </li>
          );
        })}</ul>
      )}
      {!all && matching.length > FIRST && <div><Button type="button" variant="outline" onClick={() => setAll(true)}>Show all {matching.length}</Button></div>}

      {destination && <Panel open={offsite} onOpenChange={setOffsite} title="In Backblaze" size="wide">
        <OffsiteArchives key={destination.revision} provider={B2_PROVIDER} revision={destination.revision} refreshConnection={reload} location={[destination.bucket, destination.prefix].filter(Boolean).join("/")} />
      </Panel>}
      {restoring && <RestoreProject key={restoring.id} run={restoring} onClose={() => setRestoring(null)} reload={reload} />}
    </section>
  );
}

function RestoreProject({ run, onClose, reload }: { run: ProjectBackupRun; onClose: () => void; reload: () => Promise<unknown> }) {
  const [name, setName] = useState(`${run.projectName} (restored)`);
  const [starting, setStarting] = useState(false);
  async function start() {
    setStarting(true);
    try {
      await api.restoreProjectBackup(run.id, name.trim());
      await reload();
      notify.success("Restore started. Its archive shows how it goes.");
      onClose();
    } catch (error) { notify.error(error, "The restore did not start"); }
    finally { setStarting(false); }
  }
  return (
    <Panel open onOpenChange={(open) => { if (!open) onClose(); }} title={`Restore ${run.projectName}`} description="It comes back as a new project beside the original, which is not touched. It does not start until you deploy it."
      footer={<div className={styles.footer}><Button type="button" disabled={starting || !name.trim()} onClick={() => void start()}>{starting && <Loader size={14} className="spin" />}Restore</Button></div>}>
      <Field label="Name for the new project" htmlFor="restore-name"><Input id="restore-name" value={name} maxLength={200} onChange={(event) => setName(event.target.value)} /></Field>
    </Panel>
  );
}
