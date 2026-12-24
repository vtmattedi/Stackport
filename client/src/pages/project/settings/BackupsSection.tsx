import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../../../api/client";
import type { ProjectBackupSettings } from "../../../api/types";
import { AppSelect } from "../../../components/AppSelect";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Hint } from "../../../components/ui/text";
import { BACKUP_COPY_MODES, COMPOSE_SERVICE_NAME } from "../../../lib/backupModes";
import { formatShortDateTime } from "../../../lib/format";
import { useProjectPage } from "../ProjectContext";
import { useSettingsDraft } from "./drafts";
import { ActionRow, SettingsCard, SettingsSection } from "./parts";
import styles from "./Settings.module.scss";

export function BackupsSection() {
  const { instance } = useProjectPage();
  const modes = useQuery({ queryKey: ["backup", "scheduled", "projects"], queryFn: api.getProjectBackupSettings });
  const schedules = useQuery({ queryKey: ["backup", "scheduled", "project-backups"], queryFn: api.getProjectBackups });
  const saved = modes.data?.projects.find((item) => item.projectId === instance.id);
  const schedule = schedules.data?.schedules.find((item) => item.projectId === instance.id);
  const last = schedules.data?.runs.find((run) => run.projectId === instance.id && run.archiveState === "done");
  const [draft, setDraft] = useState<Partial<ProjectBackupSettings>>({});

  const copyMode = draft.copyMode ?? saved?.copyMode ?? "snapshot";
  const service = draft.dumpService ?? saved?.dumpService ?? "";
  const command = draft.dumpCommand ?? saved?.dumpCommand ?? "";
  const dump = copyMode === "dump";
  const badService = dump && !!service.trim() && !COMPOSE_SERVICE_NAME.test(service.trim());
  useSettingsDraft("backups", {
    changed: !!saved && (copyMode !== saved.copyMode || service !== (saved.dumpService ?? "") || command !== (saved.dumpCommand ?? "")),
    problem: dump && (!service.trim() || badService || !command.trim()) ? "The backup needs a service and a command to run in it." : null,
    save: async () => {
      await api.saveProjectBackupSettings(instance.id, { copyMode, dumpService: service.trim() || null, dumpCommand: command.trim() || null });
      await modes.refetch();
      setDraft({});
    },
    discard: () => setDraft({}),
  });

  return (
    <SettingsSection id="backups" title="Backups">
      <SettingsCard scope="instance">
        <ActionRow title={schedule?.enabled && schedule.nextRun ? `Next backup ${formatShortDateTime(new Date(schedule.nextRun).toISOString())}` : "No schedule of its own"}
          hint={<>{last ? `Last one ${formatShortDateTime(new Date(last.createdAt).toISOString())}. ` : ""}The full backup of the server includes this project too.</>}>
          <Button asChild variant="outline"><Link to={`/server/backups?project=${instance.id}`}>{schedule?.enabled ? "Change the schedule" : "Set a schedule"}</Link></Button>
        </ActionRow>
        {modes.error ? <Hint role="alert" className="text-destructive">{modes.error.message}</Hint> : (
          <div className={styles.fields}>
            <Field className={styles.wide} label="How it is copied while it runs" htmlFor="backup-mode" hint={BACKUP_COPY_MODES.find((mode) => mode.value === copyMode)?.hint}>
              <AppSelect id="backup-mode" value={copyMode} disabled={!saved} options={BACKUP_COPY_MODES.map(({ value, label }) => ({ value, label }))}
                onValueChange={(value) => setDraft((current) => ({ ...current, copyMode: value as ProjectBackupSettings["copyMode"] }))} />
            </Field>
            {dump && <>
              <Field label="Compose service" htmlFor="backup-service" error={badService ? "Use the service's name in the Compose file, such as db." : undefined}>
                <Input id="backup-service" className="font-mono" value={service} placeholder="db" maxLength={63} onChange={(event) => setDraft((current) => ({ ...current, dumpService: event.target.value }))} />
              </Field>
              <Field className={styles.wide} label="Command" htmlFor="backup-command" hint="Runs inside that container and has to write the dump to standard output.">
                <Input id="backup-command" className="font-mono" value={command} maxLength={4000} onChange={(event) => setDraft((current) => ({ ...current, dumpCommand: event.target.value }))} />
              </Field>
              {modes.data && command !== modes.data.postgresDumpCommand && <div><Button type="button" variant="outline" size="sm" onClick={() => setDraft((current) => ({ ...current, dumpCommand: modes.data.postgresDumpCommand }))}>Use the Postgres command</Button></div>}
            </>}
          </div>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
