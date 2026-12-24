import { useState } from "react";
import { Loader } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { api } from "../../../api/client";
import { useConfirm } from "../../../components/ConfirmDialog";
import { MoveProjectDialog } from "../../../components/MoveProjectDialog";
import { Button } from "../../../components/ui/button";
import { useDiscardUnsavedChanges } from "../../../components/UnsavedChanges";
import { useSystemActions } from "../../../context/SystemContext";
import { notify } from "../../../lib/notify";
import { projectPath } from "../../../lib/projectRoutes";
import { usePeers } from "../../../lib/usePeers";
import { useProjectPage } from "../ProjectContext";
import { ActionRow, SettingsCard, SettingsSection } from "./parts";

export function RemovalSection() {
  const { project, instance, siblings, domains, running } = useProjectPage();
  const { data: peers } = usePeers();
  const { startProjectAction, refreshProjects } = useSystemActions();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const discardUnsaved = useDiscardUnsavedChanges();
  const [moving, setMoving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const several = siblings.length > 1;
  const canMove = (peers?.controlling.length ?? 0) > 0;

  async function purge() {
    if (!(await confirm({
      title: `Delete all data of ${instance.name}?`,
      description: "Stops it, then removes its containers and the volumes its Compose file declares. What is in those volumes is gone for good. External volumes stay.",
      confirmLabel: "Delete the data", destructive: true, requireText: instance.name,
    }))) return;
    await startProjectAction(instance.id, "stop-purge");
  }

  async function remove(work: () => Promise<unknown>, name: string, to: string) {
    setDeleting(true);
    try {
      await work();
      notify.success(`${name} deleted.`);
      discardUnsaved();
      refreshProjects();
      navigate(to);
    } catch (error) {
      notify.error(error, `${name} could not be deleted`);
      setDeleting(false);
    }
  }

  async function removeInstance() {
    if (await confirm({
      title: `Delete the instance ${instance.instanceName}?`,
      description: "Stops and removes its containers, files, hostnames, variables and history. The project's other instances are not touched. This cannot be undone.",
      confirmLabel: "Delete the instance", destructive: true, requireText: instance.instanceName,
    })) await remove(() => api.deleteInstance(instance.id), instance.instanceName, projectPath(siblings[0]));
  }

  async function removeProject() {
    if (await confirm({
      title: `Delete ${project.name}${several ? ` and its ${siblings.length} instances` : ""}?`,
      description: "Its settings, variables, hostnames and history leave Stackport. Containers that are running keep running, so stop it first to take them down. Its files and volumes stay on the server.",
      confirmLabel: "Delete the project", destructive: true, requireText: project.name,
    })) await remove(() => api.deleteProject(project.id), project.name, "/projects");
  }

  return (
    <SettingsSection id="move" title="Move or delete">
      {canMove && <SettingsCard scope="project">
        <ActionRow title="Move to another server" hint={several ? "Only a project with one instance can move. Use a full backup for this one." : "Stops it, copies it with all its data, checks the copy and starts it there. This one is removed only after you say so."}>
          <Button type="button" variant="outline" disabled={several || !!running} onClick={() => setMoving(true)}>Move</Button>
        </ActionRow>
      </SettingsCard>}
      <SettingsCard scope="instance">
        <ActionRow title="Delete its data" hint="Stops it and empties its volumes. The project and its settings stay.">
          <Button type="button" variant="outline" className="text-destructive" disabled={!!running} onClick={() => void purge()}>Delete data</Button>
        </ActionRow>
        {!instance.isPrimary && <ActionRow title="Delete this instance" hint="The project and its other instances stay.">
          <Button type="button" variant="destructive" disabled={deleting || !!running} onClick={() => void removeInstance()}>Delete instance</Button>
        </ActionRow>}
      </SettingsCard>
      <SettingsCard scope="project">
        <ActionRow title="Delete the project" hint={several ? "With every instance it has." : "It leaves Stackport. Stop it first: containers that are running keep running."}>
          <Button type="button" variant="destructive" disabled={deleting || !!running} onClick={() => void removeProject()}>{deleting && <Loader size={14} className="spin" />}Delete project</Button>
        </ActionRow>
      </SettingsCard>
      {moving && <MoveProjectDialog source={{ kind: "local" }} projectId={project.id} projectName={project.name} githubRepo={project.githubRepo} currentHostname={domains[0]?.domain ?? null} onClose={() => setMoving(false)} />}
    </SettingsSection>
  );
}
