import { useState } from "react";
import { Link } from "react-router-dom";
import { Loader } from "lucide-react";
import { api } from "../../../api/client";
import type { BackupSchedule, ProjectBackupSchedule } from "../../../api/types";
import { AppSelect } from "../../../components/AppSelect";
import { NumberInput } from "../../../components/NumberInput";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Panel } from "../../../components/ui/panel";
import { Hint } from "../../../components/ui/text";
import { notify } from "../../../lib/notify";
import { SwitchRow } from "../../project/settings/parts";
import styles from "./Backups.module.scss";

const DAYS = [{ value: "daily", label: "Every day" }, ...["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((day, index) => ({ value: String(index), label: `Every ${day}` }))];
const TITLE = { full: "Back up everything", configuration: "Back up the settings", project: "Back up one project" };

type Draft = Pick<BackupSchedule, "enabled" | "timeUtc" | "weekday" | "keepCount">;

/** The time in the reader's own zone, because schedules run in UTC. */
function localTime(timeUtc: string): string {
  const [hour = 0, minute = 0] = timeUtc.split(":").map(Number);
  const at = new Date();
  at.setUTCHours(hour, minute, 0, 0);
  return at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** One schedule: the whole server's, its settings', or one project's. */
export function SchedulePanel({ scope, projectId, schedules, projects, configured, busy, onClose, setPassphrase, reload }: {
  scope: "full" | "configuration" | "project"; projectId: number | null; schedules: BackupSchedule[]; projects: ProjectBackupSchedule[];
  configured: boolean; busy: boolean; onClose: () => void; setPassphrase: () => void; reload: () => Promise<unknown>;
}) {
  const [picked, setPicked] = useState(projectId);
  const [draft, setDraft] = useState<Partial<Draft>>({});
  const server = schedules.find((schedule) => schedule.scope === scope);
  const [window, setWindow] = useState<number | null>(server?.windowMinutes ?? 120);
  const [working, setWorking] = useState<"save" | "run" | null>(null);
  const project = projects.find((schedule) => schedule.projectId === picked);
  const saved = scope === "project" ? project : server;
  // Someone who opens this for a schedule that is off came to turn it on.
  const value: Draft = { enabled: true, timeUtc: saved?.timeUtc ?? "03:00", weekday: saved?.weekday ?? null, keepCount: saved?.keepCount ?? 7, ...draft };
  const [emptyKeep, setEmptyKeep] = useState(false);
  const change = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));

  async function save() {
    if (!saved) return;
    setWorking("save");
    try {
      if (scope === "project") await api.saveProjectBackupSchedule(picked!, value);
      else await api.updateBackupSchedule(scope === "full" ? { full: { ...value, windowMinutes: Number(window) } } : { configuration: value });
      await reload();
      notify.success(value.enabled ? "Schedule saved." : "Schedule turned off.");
      onClose();
    } catch (error) { notify.error(error, "The schedule was not saved"); }
    finally { setWorking(null); }
  }
  async function run() {
    setWorking("run");
    try {
      if (scope === "project") await api.runProjectBackup(picked!);
      else await api.runScheduledBackup(scope);
      await reload();
      notify.success("Backup started. It shows under Archives.");
      onClose();
    } catch (error) { notify.error(error, "The backup did not start"); }
    finally { setWorking(null); }
  }

  const invalid = !value.timeUtc || emptyKeep || (scope === "full" && window === null) || (value.enabled && !configured);
  return (
    <Panel open onOpenChange={(open) => { if (!open) onClose(); }} title={scope === "project" && project ? `Back up ${project.projectName}` : TITLE[scope]}
      footer={<div className={styles.footer}>
        <Button type="button" variant="outline" disabled={!saved || !!working || busy || !configured} onClick={() => void run()}>{working === "run" && <Loader size={14} className="spin" />}Back up now</Button>
        <Button type="button" disabled={!saved || !!working || invalid} onClick={() => void save()}>{working === "save" && <Loader size={14} className="spin" />}Save schedule</Button>
      </div>}>
      <div className={styles.form}>
        {scope === "project" && projectId === null && (
          <Field label="Project" htmlFor="schedule-project">
            <AppSelect id="schedule-project" value={picked === null ? "" : String(picked)} onValueChange={(next) => { setPicked(Number(next)); setDraft({}); }}
              options={[{ value: "", label: "Choose a project", disabled: true }, ...projects.map((item) => ({ value: String(item.projectId), label: item.enabled ? `${item.projectName} (scheduled)` : item.projectName }))]} />
          </Field>
        )}
        {!configured && <div className="grid gap-2"><p role="alert" className="text-sm text-[var(--warning)]">Backups are encrypted, so a schedule needs a passphrase first.</p><div><Button type="button" variant="outline" onClick={setPassphrase}>Set a passphrase</Button></div></div>}
        {saved && <>
          <SwitchRow title="Run by itself" hint={scope === "full" ? "Projects keep running while they are copied." : scope === "project" ? "Besides the backup of everything, which includes this project too." : "Small and quick: no project data in it."} checked={value.enabled} onChange={(enabled) => change({ enabled })} />
          {value.enabled && <>
            <div className={styles.pair}>
              <Field label="How often" htmlFor="schedule-day"><AppSelect id="schedule-day" value={value.weekday === null ? "daily" : String(value.weekday)} options={DAYS} onValueChange={(day) => change({ weekday: day === "daily" ? null : Number(day) })} /></Field>
              <Field label="Start, in UTC" htmlFor="schedule-time" hint={value.timeUtc ? `${localTime(value.timeUtc)} where you are.` : undefined}><Input id="schedule-time" type="time" value={value.timeUtc} onChange={(event) => change({ timeUtc: event.target.value })} /></Field>
              <Field label="Copies to keep here" htmlFor="schedule-keep" hint="Older ones are deleted from this server."><NumberInput id="schedule-keep" min={1} max={90} value={emptyKeep ? null : value.keepCount} onValueChange={(count) => { setEmptyKeep(count === null); if (count !== null) change({ keepCount: count }); }} /></Field>
              {scope === "full" && <Field label="Start projects within" htmlFor="schedule-window" hint="No project starts copying after this."><NumberInput id="schedule-window" min={30} max={720} suffix="min" value={window} onValueChange={setWindow} /></Field>}
            </div>
          </>}
          {scope === "project" && project && <Hint><Link className="ext-link" to={`/instances/${project.projectId}/settings#backups`}>How this project is copied while it runs</Link></Hint>}
        </>}
      </div>
    </Panel>
  );
}
