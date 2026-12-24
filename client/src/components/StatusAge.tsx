import styles from "./StatusAge.module.scss";

function ago(seconds: number): string {
  if (seconds < 90) return `${Math.round(seconds)} seconds ago`;
  return `${Math.round(seconds / 60)} minutes ago`;
}

/** Beside a state that is not current: when it was true. Nothing while it is. */
export function StatusAge({ stale, age, checking }: { stale: boolean; age: number | null; checking: boolean }) {
  if (!stale || age === null) return null;
  return <span className={styles.age} role="status">As of {ago(age)}{checking ? ", checking…" : ""}</span>;
}
