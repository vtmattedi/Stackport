import type { ReactNode } from "react";
import { Switch } from "../../../components/ui/switch";
import { useProjectPage } from "../ProjectContext";
import styles from "./Settings.module.scss";

export function SettingsSection({ id, title, description, children }: { id: string; title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className={styles.section} aria-labelledby={`${id}-title`}>
      <header><h2 id={`${id}-title`}>{title}</h2>{description && <p>{description}</p>}</header>
      {children}
    </section>
  );
}

/** A card of settings. Says whose they are once a project has more than one instance. */
export function SettingsCard({ scope, children }: { scope: "project" | "instance"; children: ReactNode }) {
  const { instance, siblings } = useProjectPage();
  return (
    <div className={styles.card}>
      {siblings.length > 1 && <p className={styles.scope}>{scope === "project" ? "Whole project" : `This instance: ${instance.instanceName}`}</p>}
      {children}
    </div>
  );
}

/** A setting that is on or off, with what it does. */
export function SwitchRow({ title, hint, checked, disabled, onChange }: { title: ReactNode; hint?: ReactNode; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className={styles.switchRow}>
      <span><span>{title}</span>{hint && <small>{hint}</small>}</span>
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </label>
  );
}

/** A thing to do, what it means, and its button. */
export function ActionRow({ title, hint, children }: { title: ReactNode; hint: ReactNode; children: ReactNode }) {
  return <div className={styles.switchRow}><span><span>{title}</span><small>{hint}</small></span>{children}</div>;
}
