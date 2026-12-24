import { Loader } from "lucide-react";
import { Button } from "./ui/button";
import styles from "./SaveBar.module.scss";

/** Stays in view while something on the page is unsaved. One bar per page, however many forms it has. */
export function SaveBar({ shown, saving, label = "Unsaved changes", saveLabel = "Save", disabled, error, onSave, onDiscard }: {
  shown: boolean; saving: boolean; label?: string; saveLabel?: string; disabled?: boolean; error?: string;
  onSave: () => void; onDiscard: () => void;
}) {
  if (!shown) return null;
  return (
    <div className={styles.dock}>
      <div className={styles.bar} role="region" aria-label="Unsaved changes">
        <span className={error ? styles.error : undefined} role={error ? "alert" : "status"}>{error || label}</span>
        <span className={styles.actions}>
          <Button type="button" variant="ghost" onClick={onDiscard} disabled={saving}>Discard</Button>
          <Button type="button" onClick={onSave} disabled={saving || disabled}>{saving && <Loader size={14} className="spin" />}{saveLabel}</Button>
        </span>
      </div>
    </div>
  );
}
