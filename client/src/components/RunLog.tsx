import { useEffect, useState } from "react";
import { Loader } from "lucide-react";
import { api } from "../api/client";
import { failureLines } from "../lib/deploySteps";
import styles from "./RunLog.module.scss";

/** The kept output of a finished run. When it failed, the lines that say why come first. */
export function RunLog({ id, failed }: { id: string; failed: boolean }) {
  const [log, setLog] = useState<string | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    api.getActionLog(id, abort.signal).then(setLog).catch(() => { if (!abort.signal.aborted) setLog(""); });
    return () => abort.abort();
  }, [id]);
  if (log === null) return <Loader size={15} className="spin" aria-label="Loading the log" />;
  if (!log) return <p className={styles.gone}>The log of this run is no longer stored.</p>;
  const why = failed ? failureLines(log) : [];
  return why.length > 0 ? <>
    <pre className={styles.why}>{why.join("\n")}</pre>
    <details><summary>Full log</summary><pre className={styles.log}>{log}</pre></details>
  </> : <pre className={styles.log}>{log}</pre>;
}
