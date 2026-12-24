import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileDiff, ShieldAlert } from "lucide-react";
import { api } from "../../api/client";
import type { PolicyViolation } from "../../api/types";
import { queryKeys } from "../../lib/queryKeys";
import { ComposeRepairDialog } from "../../components/ComposeRepairDialog";
import { Button } from "../../components/ui/button";
import styles from "./PolicyViolations.module.scss";

function ViolationTable({ violations }: { violations: PolicyViolation[] }) {
  return (
    <table className={styles.table}>
      <thead>
        <tr><th>Service</th><th>Key</th><th>Problem</th><th>How to fix</th></tr>
      </thead>
      <tbody>
        {violations.map((v, i) => (
          <tr key={i}>
            <td className="mono">{v.service}</td>
            <td className="mono">{v.key}</td>
            <td>{v.problem}</td>
            <td>{v.fix}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The Compose policy a deploy enforces, checked against the file in the checkout, so a
 *  violation shows as a list (service, key, fix) before the deploy fails on it. The file is
 *  checked as written (every project) and as Compose resolves it (rejected for a project that
 *  enforces the policy, a warning for one that does not). Refetched when a project action
 *  ends (the ["project", id] prefix is invalidated then). */
export function PolicyViolations({ projectId }: { projectId: number }) {
  const [reviewOpen, setReviewOpen] = useState(false);
  const { data } = useQuery({
    queryKey: queryKeys.projectComposePolicy(projectId),
    queryFn: () => api.getProjectComposePolicy(projectId),
  });
  if (!data || !data.composeFile) return null;

  const raw = data.violations;
  const { checked, reason, previewUnavailable, violations: resolved } = data.resolved;
  const unresolved = !checked;
  if (raw.length === 0 && resolved.length === 0 && !unresolved) return null;

  const blocks = raw.length > 0 || (data.enforced && (resolved.length > 0 || (unresolved && !previewUnavailable)));
  const title = raw.length > 0 || resolved.length > 0
    ? `${data.composeFile} breaks this server's rules, ${blocks ? "so deploys are refused" : "which this project only gets a warning for"}`
    : previewUnavailable ? `${data.composeFile} cannot be checked from here before a deploy`
    : `${data.composeFile} could not be read by Compose${blocks ? ", so deploys are refused" : ""}`;
  return (
    <section className={blocks ? styles.panel : `${styles.panel} ${styles.warn}`} role={blocks ? "alert" : "status"}>
      <div className={styles.head}>
        <h2 className={styles.title}><ShieldAlert size={16} aria-hidden="true" />{title}</h2>
        <Button type="button" variant="outline" size="sm" onClick={() => setReviewOpen(true)}><FileDiff size={14} />See a fix</Button>
      </div>
      {(raw.length > 0 || resolved.length > 0) && <ViolationTable violations={[...raw, ...resolved]} />}
      {unresolved && reason && <p className="mono">{reason}</p>}
      {reviewOpen && <ComposeRepairDialog projectId={projectId} onClose={() => setReviewOpen(false)} />}
    </section>
  );
}
