import { useState } from "react";
import { Button } from "./ui/button";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import styles from "./UpdateNotice.module.scss";

const DISMISSED_KEY = "stackport.update-notice-dismissed";
const POLL_MS = 5 * 60_000;

/** Tells the operator, on every page, that a newer Stackport is available, or that the installed release was withdrawn.
 *  The server checks every couple of hours; this only reads its cached result. A withdrawal cannot be dismissed. */
export function UpdateNotice() {
  const { data } = useQuery({
    queryKey: ["stackport-update-summary"], queryFn: api.getAppUpdateSummary,
    refetchInterval: POLL_MS, refetchOnWindowFocus: true, retry: false, staleTime: POLL_MS / 2,
  });
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(DISMISSED_KEY); } catch { return null; }
  });
  if (!data) return null;
  const installed = data.installed ?? "This version";

  if (data.installedWithdrawn) {
    return <aside className={`${styles.notice} ${styles.danger}`} role="alert">
      <span><strong>{installed} has been withdrawn and is not suited for use.</strong> You should update{data.latest ? ` to ${data.latest.label}` : ""} now.</span>
      <Link to="/host/maintenance">Open updates</Link>
    </aside>;
  }
  if (!data.latest || dismissed === data.latest.label) return null;
  const label = data.latest.label;
  return <aside className={styles.notice} role="status">
    <span>Stackport {label} is available{data.installed ? ` (installed ${data.installed})` : ""}.</span>
    <Link to="/host/maintenance">Review update</Link>
    <Button variant="outline" type="button" onClick={() => {
      try { localStorage.setItem(DISMISSED_KEY, label); } catch { /* Not being able to remember a dismissal only shows the notice again. */ }
      setDismissed(label);
    }}>Dismiss</Button>
  </aside>;
}
