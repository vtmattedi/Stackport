import { useState, type FormEvent } from "react";
import { useUnsavedChanges } from "../../components/UnsavedChanges";
import { useQuery } from "@tanstack/react-query";
import { Loader } from "lucide-react";
import { api } from "../../api/client";
import type { ProjectBackupCopyMode, ProjectBackupSettingsView } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Hint, Prose } from "../../components/ui/text";
import { notify } from "../../lib/notify";

const modes: { value: ProjectBackupCopyMode; label: string; hint: string }[] = [
  { value: "snapshot", label: "Snapshot (default)", hint: "Copies while the project runs, then pauses its containers for a moment to catch up on the last changes, so every volume is saved as it was at one instant. Nothing is stopped or restarted." },
  { value: "dump", label: "Dump, then snapshot", hint: "Runs a command in one service first (such as pg_dump) and keeps its output in the project's .stackport-dumps directory, then takes a snapshot. The cleanest copy of a database." },
  { value: "live", label: "Online, accept changes", hint: "Copies while the project runs and never pauses it. Files written during the copy may come from different moments." },
  { value: "verified", label: "Online, verified", hint: "Copies while the project runs and fails if its data changes during the copy." },
  { value: "stop", label: "Stop during the copy", hint: "Stops the project's containers while it is copied and starts them again afterwards. The project is offline for that time." },
];
const SERVICE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;

function ProjectRow({ project, postgresDumpCommand, reload }: { project: ProjectBackupSettingsView; postgresDumpCommand: string; reload: () => Promise<unknown> }) {
  const [copyMode, setCopyMode] = useState(project.copyMode);
  const [dumpService, setDumpService] = useState(project.dumpService ?? "");
  const [dumpCommand, setDumpCommand] = useState(project.dumpCommand ?? "");
  const [pending, setPending] = useState(false);
  const id = `project-backup-${project.projectId}`;
  const dump = copyMode === "dump";
  const changed = copyMode !== project.copyMode || dumpService !== (project.dumpService ?? "") || dumpCommand !== (project.dumpCommand ?? "");
  useUnsavedChanges(changed);
  const serviceError = dump && dumpService.trim() && !SERVICE_NAME.test(dumpService.trim()) ? "Enter the Compose service name, such as db." : undefined;
  const ready = !dump || (SERVICE_NAME.test(dumpService.trim()) && dumpCommand.trim().length > 0);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    try {
      await api.saveProjectBackupSettings(project.projectId, { copyMode, dumpService: dumpService.trim() || null, dumpCommand: dumpCommand.trim() || null });
      await reload();
      notify.success(`Backup copy mode saved for ${project.projectName}.`);
    } catch (error) { notify.error(error, "Could not save the copy mode"); }
    finally { setPending(false); }
  }
  return (
    <li className="rounded border border-[var(--border)] p-3">
      <form onSubmit={submit}>
        <Stack gap={3}>
          <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
            <strong className="text-sm break-all sm:pt-7">{project.projectName}</strong>
            <Field label="Copy mode while running" htmlFor={`${id}-mode`} hint={modes.find((mode) => mode.value === copyMode)?.hint}>
              <AppSelect id={`${id}-mode`} value={copyMode} options={modes.map(({ value, label }) => ({ value, label }))}
                onValueChange={(value) => setCopyMode(value as ProjectBackupCopyMode)} />
            </Field>
          </div>
          {dump && <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
            <Field label="Service" htmlFor={`${id}-service`} error={serviceError}>
              <Input id={`${id}-service`} value={dumpService} placeholder="db" maxLength={63} onChange={(event) => setDumpService(event.target.value)} />
            </Field>
            <Field label="Dump command" htmlFor={`${id}-command`} hint="Runs with sh -c inside the service's container and must write the dump to standard output.">
              <Input id={`${id}-command`} value={dumpCommand} maxLength={4000} className="font-mono" onChange={(event) => setDumpCommand(event.target.value)} />
            </Field>
          </div>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={pending || !changed || !ready}>Save</Button>
            {dump && dumpCommand !== postgresDumpCommand && <Button type="button" variant="outline" size="sm" disabled={pending}
              onClick={() => setDumpCommand(postgresDumpCommand)}>Use the Postgres command</Button>}
          </div>
        </Stack>
      </form>
    </li>
  );
}

/** How backups copy each running project. */
export function ProjectBackupModes() {
  const status = useQuery({ queryKey: ["backup", "scheduled", "projects"], queryFn: api.getProjectBackupSettings });
  const data = status.data;
  return (
    <details className="rounded border border-border p-3">
      <summary className="cursor-pointer text-sm font-semibold">Project copy modes</summary>
      <div className="mt-3">
        <Stack gap={3}>
          <Prose>Choose how full and project backups, manual and scheduled, copy each project while it runs. A stopped project is always copied as it is. Docker volumes a project mounts without declaring them, such as an image's anonymous volumes, are backed up too.</Prose>
          {status.error ? <Alert variant="destructive"><AlertDescription>{status.error.message}</AlertDescription></Alert>
            : !data ? <Loader className="spin" size={16} aria-label="Loading project copy modes" />
            : data.projects.length === 0 ? <Hint>No projects yet.</Hint>
            : <ul className="grid gap-2">
              {data.projects.map((project) => <ProjectRow key={`${project.projectId}-${project.copyMode}-${project.dumpService ?? ""}-${project.dumpCommand ?? ""}`}
                project={project} postgresDumpCommand={data.postgresDumpCommand} reload={status.refetch} />)}
            </ul>}
          <Hint>A snapshot is enough for most projects, and a database recovers from it as after a power cut. For Postgres, "Dump, then snapshot" adds a pg_dump you can restore with pg_restore.</Hint>
        </Stack>
      </div>
    </details>
  );
}
