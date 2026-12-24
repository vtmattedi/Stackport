import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../../api/client";
import type { Instance } from "../../../api/types";
import { AppSelect } from "../../../components/AppSelect";
import { NumberInput } from "../../../components/NumberInput";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { useProjectPage } from "../ProjectContext";
import { useSettingsDraft } from "./drafts";
import { SettingsCard, SettingsSection, SwitchRow } from "./parts";
import styles from "./Settings.module.scss";

const INTERVALS = [
  { label: "Only after a deploy", value: "0" },
  { label: "Every 30 seconds", value: "30" },
  { label: "Every minute", value: "60" },
  { label: "Every 5 minutes", value: "300" },
  { label: "Every 15 minutes", value: "900" },
  { label: "Every 30 minutes", value: "1800" },
  { label: "Every hour", value: "3600" },
];
const KEYS = ["healthCheckEndpoint", "healthCheckDomainId", "healthCheckIntervalS", "deployHealthGraceS", "autoRollbackUnhealthy"] as const;
type HealthDraft = Partial<Pick<Instance, (typeof KEYS)[number]>>;

export function HealthSection() {
  const { instance, setInstance, domains, path } = useProjectPage();
  const [draft, setDraft] = useState<HealthDraft>({});
  const values = { ...instance, ...draft };
  const edit = (patch: HealthDraft) => setDraft((current) => ({ ...current, ...patch }));
  useSettingsDraft("health", {
    changed: KEYS.some((key) => values[key] !== instance[key]),
    save: async () => { setInstance(await api.updateInstance(instance.id, draft)); setDraft({}); },
    discard: () => setDraft({}),
  });

  return (
    <SettingsSection id="health" title="Health checks" description="A request to the site that should succeed. It decides whether a deploy worked, and whether the project counts as live.">
      <SettingsCard scope="instance">
        <div className={styles.fields}>
          <Field label="Address to check" htmlFor="project-health-domain" hint={domains.length === 0 ? <>It needs a hostname. Add one under <Link className="ext-link" to={path("domains")}>Domains and ports</Link>.</> : undefined}>
            <AppSelect id="project-health-domain" value={values.healthCheckDomainId === null ? "" : String(values.healthCheckDomainId)} disabled={domains.length === 0}
              onValueChange={(value) => edit({ healthCheckDomainId: value ? Number(value) : null })}
              options={[{ value: "", label: "The first hostname" }, ...domains.map((domain) => ({ value: String(domain.id), label: domain.useSsl ? domain.domain : `${domain.domain} (HTTP)` }))]} />
          </Field>
          <Field label="Path" htmlFor="project-health-path" hint="Empty: a deploy counts as done once the containers run.">
            <Input id="project-health-path" className="font-mono" placeholder="/health" value={values.healthCheckEndpoint ?? ""} onChange={(event) => edit({ healthCheckEndpoint: event.target.value || null })} />
          </Field>
          <Field label="How often" htmlFor="project-health-interval">
            <AppSelect id="project-health-interval" options={INTERVALS.some((item) => item.value === String(values.healthCheckIntervalS)) ? INTERVALS : [...INTERVALS, { value: String(values.healthCheckIntervalS), label: `Every ${values.healthCheckIntervalS} seconds` }]}
              value={String(values.healthCheckIntervalS)} onValueChange={(value) => edit({ healthCheckIntervalS: Number(value) })} />
          </Field>
          <Field label="Time a deploy has to pass it" htmlFor="project-health-grace">
            <NumberInput id="project-health-grace" min={5} max={600} suffix="s" value={values.deployHealthGraceS} onValueChange={(value) => edit({ deployHealthGraceS: value ?? 60 })} />
          </Field>
        </div>
        <SwitchRow title="Go back if a deploy does not pass" hint="The previous version is put back automatically." checked={values.autoRollbackUnhealthy} onChange={(on) => edit({ autoRollbackUnhealthy: on })} />
      </SettingsCard>
    </SettingsSection>
  );
}
