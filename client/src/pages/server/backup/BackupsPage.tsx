import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Archive, CircleAlert, CircleCheck, TriangleAlert, Upload } from "lucide-react";
import type { BackupSchedule, ProjectBackupSchedule } from "../../../api/types";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { backupVerdict, scheduleText } from "../../../lib/backups";
import { formatShortDateTime, formatTimeAgo } from "../../../lib/format";
import { Archives } from "./Archives";
import { BackupNowPanel } from "./BackupNowPanel";
import { DestinationPanel } from "./Destination";
import { PassphrasePanel } from "./Passphrase";
import { useFullBackups, useProjectBackups, useScheduledBackups } from "./queries";
import { Restore } from "./Restore";
import { SchedulePanel } from "./SchedulePanel";
import styles from "./Backups.module.scss";

type Open = "now" | "destination" | "passphrase" | "full" | "configuration" | "project" | null;
/** Addresses of the tabs this page used to have. */
const OLD_TABS = new Map<string, Open>([["manual", "now"], ["destinations", "destination"], ["external", "destination"]]);
const ICON = { ok: CircleCheck, warn: TriangleAlert, bad: CircleAlert };
const when = (at: number) => formatShortDateTime(new Date(at).toISOString());

export default function BackupsPage() {
  const [params, setParams] = useSearchParams();
  const asked = params.get("backupTab");
  const status = useScheduledBackups();
  const manual = useFullBackups();
  const projects = useProjectBackups();
  const [open, setOpen] = useState<Open>(() => params.get("project") ? "project" : OLD_TABS.get(asked ?? "") ?? null);
  const [projectId, setProjectId] = useState<number | null>(() => Number(params.get("project")) || null);

  if (asked === "restore") return <Restore connectDestination={() => { setOpen("destination"); setParams({}); }} />;
  if (!status.data) return status.error ? <Alert variant="destructive"><AlertDescription>The backups could not be read: {status.error.message}</AlertDescription></Alert> : <p className={styles.empty}>Loading…</p>;

  const { settings, runs, recoveringProjects } = status.data;
  const verdict = backupVerdict(status.data, manual.data?.backups ?? [], Date.now());
  const Icon = ICON[verdict.tone];
  const own = (projects.data?.schedules ?? []).filter(({ enabled }) => enabled);
  const busy = recoveringProjects || runs.some(({ archiveState }) => archiveState === "queued" || archiveState === "running");
  const reload = () => Promise.all([status.refetch(), projects.refetch(), manual.refetch()]);
  const show = (next: Open, id: number | null = null) => { setProjectId(id); setOpen(next); };
  function close() {
    setOpen(null);
    if (asked || params.has("project")) setParams({}, { replace: true });
  }

  function plan(key: string, title: React.ReactNode, hint: string, schedule: BackupSchedule | ProjectBackupSchedule, edit: () => void, name: string) {
    return (
      <li key={key} className={styles.row}>
        <span>{title}<small>{hint}</small></span>
        <span data-off={schedule.enabled ? undefined : ""}>{schedule.enabled ? scheduleText(schedule) : "Off"}</span>
        <span>{schedule.enabled && schedule.nextRun !== null && <>Next {when(schedule.nextRun)}<small>Keeps {schedule.keepCount} on this server</small></>}</span>
        <span className={styles.tools}><Button type="button" variant="outline" size="sm" aria-label={`Change ${name}`} onClick={edit}>{schedule.enabled ? "Change" : "Set up"}</Button></span>
      </li>
    );
  }

  return (
    <div className={styles.page}>
      <section className={styles.status} data-tone={verdict.tone} aria-labelledby="backup-verdict">
        <Icon size={26} aria-hidden="true" />
        <div>
          <h2 id="backup-verdict">{verdict.title}</h2>
          <p>{verdict.lastFull !== null && <>Last full backup {formatTimeAgo(new Date(verdict.lastFull).toISOString())}. </>}{verdict.text}</p>
        </div>
        <div className={styles.actions}>
          <Button type="button" onClick={() => show("now")}><Archive size={15} />Back up now</Button>
          <Button asChild variant="outline"><Link to="?backupTab=restore"><Upload size={15} />Restore</Link></Button>
        </div>
      </section>
      {recoveringProjects && <Alert variant="destructive"><AlertDescription>Stackport is starting projects again that a backup paused or stopped. New backups wait until that is done.</AlertDescription></Alert>}

      <section className={styles.section} aria-labelledby="backup-plan">
        <header><h2 id="backup-plan">What runs by itself</h2><Button type="button" variant="outline" size="sm" disabled={!projects.data?.schedules.length} onClick={() => show("project")}>Schedule one project</Button></header>
        <ul className={styles.list}>
          {[...settings.schedules].sort((a, b) => b.scope.localeCompare(a.scope)).map((schedule) => schedule.scope === "full"
            ? plan("full", "Everything", "Settings, secrets, and every project with its data", schedule, () => show("full"), "the full backup")
            : plan("configuration", "Settings only", "Settings, project definitions and variables, without data", schedule, () => show("configuration"), "the settings backup"))}
          {own.map((schedule) => plan(`p${schedule.projectId}`, <Link className="ext-link" to={`/instances/${schedule.projectId}/settings#backups`}>{schedule.projectName}</Link>, "One project and its data", schedule, () => show("project", schedule.projectId), schedule.projectName))}
        </ul>
        {projects.error && <p role="alert" className="text-sm text-destructive">The projects' schedules could not be read: {projects.error.message}</p>}
      </section>

      <section className={styles.section} aria-labelledby="backup-where">
        <header><h2 id="backup-where">Safe keeping</h2></header>
        <ul className={styles.list}>
          <li className={styles.row}>
            <span>Copy outside this server</span>
            <span data-off={settings.b2 ? undefined : ""}>{settings.b2 ? <>Backblaze B2<small className="mono">{[settings.b2.bucket, settings.b2.prefix].filter(Boolean).join("/")}</small></> : "None"}</span>
            <span>{settings.b2 && (settings.b2.enabled ? "New backups are copied there" : "Connected, but nothing is copied")}</span>
            <span className={styles.tools}><Button type="button" variant="outline" size="sm" onClick={() => show("destination")}>{settings.b2 ? "Change" : "Connect"}</Button></span>
          </li>
          <li className={styles.row}>
            <span>Passphrase</span>
            <span data-off={settings.passphraseConfigured ? undefined : ""}>{settings.passphraseConfigured ? "Saved" : "Not set"}</span>
            <span>{settings.passphraseConfigured ? "Keep your recovery key somewhere else" : "Schedules need one"}</span>
            <span className={styles.tools}><Button type="button" variant="outline" size="sm" onClick={() => show("passphrase")}>{settings.passphraseConfigured ? "Replace" : "Set"}</Button></span>
          </li>
        </ul>
      </section>

      <Archives manual={manual.data?.backups ?? []} server={runs} projects={projects.data?.runs ?? []} destination={settings.b2} loading={manual.isPending || projects.isPending} error={manual.error?.message} reload={reload} />

      <BackupNowPanel open={open === "now"} onClose={close} configured={settings.passphraseConfigured} busy={busy} reload={reload} />
      <DestinationPanel open={open === "destination"} onClose={close} connection={settings.b2} reload={reload} />
      <PassphrasePanel open={open === "passphrase"} onClose={close} configured={settings.passphraseConfigured} reload={reload} />
      {(open === "full" || open === "configuration" || open === "project") && (
        <SchedulePanel key={`${open}:${projectId ?? ""}`} scope={open} projectId={projectId} schedules={settings.schedules} projects={projects.data?.schedules ?? []}
          configured={settings.passphraseConfigured} busy={busy} onClose={close} setPassphrase={() => show("passphrase")} reload={reload} />
      )}
    </div>
  );
}
