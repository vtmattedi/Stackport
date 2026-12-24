import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../../api/client";
import { useSystemActions } from "../../../context/SystemContext";
import { notify } from "../../../lib/notify";
import { useProjectPage } from "../ProjectContext";
import { SettingsCard, SettingsSection, SwitchRow } from "./parts";

export function ProtectionsSection() {
  const { project } = useProjectPage();
  const { refreshProjects } = useSystemActions();
  const [saving, setSaving] = useState(false);

  async function change(work: () => Promise<unknown>) {
    setSaving(true);
    try {
      await work();
      refreshProjects();
      notify.success("Saved. It applies from the next deploy.");
    } catch (error) {
      notify.error(error, "Could not change the protection");
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSection id="protections" title="Protections" description="These save at once and apply from the next deploy.">
      <SettingsCard scope="project">
        <SwitchRow title="Refuse an unsafe Compose file" checked={project.composePolicyEnforced} disabled={saving}
          onChange={(on) => void change(() => api.setProjectComposePolicyEnforcement(project.id, on))}
          hint="A file that asks for host access or publishes ports stops the deploy. Off, it is only a warning in the log. Turn it on once this project's file passes." />
        <SwitchRow title="Limits for every container" checked={project.hardenedDefaults} disabled={saving}
          onChange={(on) => void change(() => api.setProjectHardening(project.id, on))}
          hint={<>Containers cannot gain new privileges, and get a memory and process limit when the Compose file sets none. The limits are under <Link className="ext-link" to="/settings/defaults">Project defaults</Link>.</>} />
      </SettingsCard>
    </SettingsSection>
  );
}
