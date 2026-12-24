import { useState } from "react";
import { api } from "../../../api/client";
import { Field } from "../../../components/ui/field";
import { Textarea } from "../../../components/ui/textarea";
import { useProjectPage } from "../ProjectContext";
import { useSettingsDraft } from "./drafts";
import { IsolationRow } from "./IsolationRow";
import { NetworkGroup } from "./NetworkGroup";
import { SettingsCard, SettingsSection } from "./parts";
import styles from "./Settings.module.scss";

export function NetworkingSection() {
  return (
    <SettingsSection id="networking" title="Networking" description="Who can reach these containers from inside the server. Hostnames and open ports have their own tab.">
      <SettingsCard scope="instance">
        <div className={styles.divided}><IsolationRow /></div>
        <div className={styles.divided}><NetworkGroup /></div>
        <div className={styles.divided}><ProxyExtras /></div>
      </SettingsCard>
    </SettingsSection>
  );
}

function ProxyExtras() {
  const { instance, setInstance } = useProjectPage();
  const [config, setConfig] = useState<string>();
  const [blocks, setBlocks] = useState<string>();
  const configValue = config ?? instance.nginxExtraConfig ?? "";
  const blocksValue = blocks ?? instance.nginxExtraBlocks ?? "";
  const configChanged = configValue.trim() !== (instance.nginxExtraConfig ?? "").trim();
  const blocksChanged = blocksValue.trim() !== (instance.nginxExtraBlocks ?? "").trim();
  const discard = () => { setConfig(undefined); setBlocks(undefined); };
  useSettingsDraft("proxy", {
    changed: configChanged || blocksChanged,
    save: async () => {
      setInstance(await api.updateInstance(instance.id, {
        ...(configChanged ? { nginxExtraConfig: configValue.trim() || null } : {}),
        ...(blocksChanged ? { nginxExtraBlocks: blocksValue.trim() || null } : {}),
      }));
      discard();
    },
    discard,
  });
  const [open] = useState(!!(instance.nginxExtraConfig || instance.nginxExtraBlocks));
  return (
    <details open={open}>
      <summary className="cursor-pointer">Extra Nginx configuration</summary>
      <div className={`${styles.fields} mt-4`}>
        <Field className={styles.wide} label="Inside this project's location" htmlFor="project-proxy-location" hint="For example client_max_body_size 50m;">
          <Textarea id="project-proxy-location" className="font-mono" rows={4} spellCheck={false} value={configValue} onChange={(event) => setConfig(event.target.value)} />
        </Field>
        <Field className={styles.wide} label="Extra blocks in the HTTPS server" htmlFor="project-proxy-blocks" hint="Write {{PORT}} where the container's port goes.">
          <Textarea id="project-proxy-blocks" className="font-mono" rows={6} spellCheck={false} value={blocksValue} onChange={(event) => setBlocks(event.target.value)} />
        </Field>
      </div>
    </details>
  );
}
