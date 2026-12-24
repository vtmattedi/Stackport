import { useMemo, useState } from "react";
import { api } from "../../../api/client";
import type { UpdateInstanceInput } from "../../../api/types";
import { LabelCombobox, ProjectOrganizationFields } from "../../../components/ProjectClassificationFields";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { useSystemSelector } from "../../../context/SystemContext";
import { formatShortDateTime } from "../../../lib/format";
import { classificationDraft, classificationLabelError, organizationPatch, type ClassificationDraft } from "../../../lib/projectClassification";
import { useProjectPage } from "../ProjectContext";
import { useSettingsDraft, useStoreProject } from "./drafts";
import { SettingsCard, SettingsSection } from "./parts";
import styles from "./Settings.module.scss";

export function GeneralSection() {
  const { project, instance, setInstance, siblings } = useProjectPage();
  const store = useStoreProject();
  const allProjects = useSystemSelector((snap) => snap.projects);
  const allInstances = useSystemSelector((snap) => snap.instances);
  const environments = useMemo(() => [...new Set((allInstances ?? []).flatMap((item) => item.classification?.environment ?? []))].sort(), [allInstances]);

  // Undefined while untouched, so a change made elsewhere still shows.
  const [name, setName] = useState<string>();
  const [group, setGroup] = useState<string>();
  const [labels, setLabels] = useState<ClassificationDraft>();
  const [instanceName, setInstanceName] = useState<string>();
  const [environment, setEnvironment] = useState<string>();

  const nameValue = name ?? project.name;
  const groupValue = group ?? project.groupName ?? "";
  const labelsValue = labels ?? classificationDraft(project.classification);
  const projectPatch = { ...(nameValue.trim() !== project.name ? { name: nameValue.trim() } : {}), ...organizationPatch(project, groupValue, labelsValue) };
  const discardProject = () => { setName(undefined); setGroup(undefined); setLabels(undefined); };
  useSettingsDraft("project", {
    changed: Object.keys(projectPatch).length > 0,
    problem: nameValue.trim() ? null : "Give the project a name.",
    save: async () => { store(await api.updateProject(project.id, projectPatch)); discardProject(); },
    discard: discardProject,
  });

  const instanceValue = instanceName ?? instance.instanceName;
  const environmentValue = environment ?? instance.classification?.environment ?? "";
  const instancePatch: UpdateInstanceInput = {
    ...(instanceValue.trim() !== instance.instanceName ? { name: instanceValue.trim() } : {}),
    ...(environmentValue.trim() !== (instance.classification?.environment ?? "") ? { environment: environmentValue.trim() || null } : {}),
  };
  const discardInstance = () => { setInstanceName(undefined); setEnvironment(undefined); };
  useSettingsDraft("instance", {
    changed: Object.keys(instancePatch).length > 0,
    problem: !instanceValue.trim() ? "Give the instance a name." : classificationLabelError(environmentValue),
    save: async () => { setInstance(await api.updateInstance(instance.id, instancePatch)); discardInstance(); },
    discard: discardInstance,
  });

  const several = siblings.length > 1;
  return (
    <SettingsSection id="general" title="General">
      <SettingsCard scope="project">
        <Field label="Name" htmlFor="project-name" hint="Only the name shown here changes. Folders, containers and volumes keep theirs.">
          <Input id="project-name" value={nameValue} maxLength={100} onChange={(event) => setName(event.target.value)} />
        </Field>
        <ProjectOrganizationFields group={groupValue} onGroupChange={setGroup} classification={labelsValue} onClassificationChange={setLabels} projects={allProjects ?? []} hideEnvironment />
      </SettingsCard>
      <SettingsCard scope="instance">
        <div className={styles.fields}>
          {several && <Field label="Instance name" htmlFor="instance-name"><Input id="instance-name" value={instanceValue} maxLength={100} onChange={(event) => setInstanceName(event.target.value)} /></Field>}
          <LabelCombobox label="Environment" options={environments} value={environmentValue} onChange={setEnvironment} />
        </div>
        <dl className={styles.facts}>
          {instance.deployFolder && <div><dt>Folder on the server</dt><dd className="mono">{instance.deployFolder}</dd></div>}
          <div><dt>Volumes</dt><dd>{instance.volumesManaged ? "Kept by Stackport" : "As the Compose file says"}</dd></div>
          <div><dt>Created</dt><dd>{formatShortDateTime(instance.createdAt)}</dd></div>
          <div><dt>IDs</dt><dd>Project {project.id}, instance {instance.id}</dd></div>
        </dl>
      </SettingsCard>
    </SettingsSection>
  );
}
