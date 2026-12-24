import { useEffect, useState } from "react";
import { ChevronDown, Loader } from "lucide-react";
import { api } from "../../api/client";
import type { ProjectDeploy } from "../../api/types";
import { useDeployPanel } from "../../components/deploy/DeployPanel";
import { TimeAgo } from "../../components/TimeAgo";
import { Button } from "../../components/ui/button";
import { actionLabel } from "../../lib/actionLabels";
import { failureLines } from "../../lib/deploySteps";
import type { DeploymentEntry, DeploymentState } from "../../lib/deploymentHistory";
import { cn } from "../../lib/utils";
import { useProjectPage } from "./ProjectContext";
import styles from "./DeploymentList.module.scss";

const STATE: Record<DeploymentState, string> = {
  running: "Running", live: "Live now", previous: "Finished", failed: "Failed", cancelled: "Cancelled", interrupted: "Interrupted",
};
const TRIGGER: Record<string, string> = { auto: "by the branch check", webhook: "by a push", manual: "by hand" };

function titleOf({ deploy, revision }: DeploymentEntry): string {
  if (deploy?.commitMessage) return deploy.commitMessage.split("\n")[0];
  if (deploy && deploy.kind !== "deploy") return actionLabel(deploy.kind);
  return revision?.commitSha || deploy?.commitSha ? "Deploy" : "Deploy from files";
}

/** Deploys, newest first: what changed, how it ended, and a way back to any earlier version. */
export function DeploymentList({ entries, loading, compact, openFirstFailure }: { entries: DeploymentEntry[]; loading: boolean; compact?: boolean; openFirstFailure?: boolean }) {
  if (entries.length === 0) return <p className={styles.empty}>{loading ? "Loading…" : "No deploys yet."}</p>;
  return (
    <ol className={cn(styles.list, compact && styles.compact)}>
      {entries.map((entry, index) => <Entry key={entry.key} entry={entry} compact={compact} startOpen={!!openFirstFailure && index === 0 && entry.state === "failed"} />)}
    </ol>
  );
}

function Entry({ entry, compact, startOpen }: { entry: DeploymentEntry; compact?: boolean; startOpen: boolean }) {
  const { instance, running } = useProjectPage();
  const openPanel = useDeployPanel();
  const [open, setOpen] = useState(startOpen);
  const { deploy, revision, state } = entry;
  const expandable = !compact && !!(deploy?.hasLog || revision?.blockedReason) && state !== "running";
  const notes = [
    revision?.healthFailedAt ? "did not pass its health check" : null,
    revision?.rolledBackAt ? "rolled back from" : null,
  ].filter(Boolean);
  return (
    <li>
      <div className={styles.row}>
        <span className={styles.mark} data-state={revision?.healthFailedAt && state === "live" ? "unhealthy" : state} aria-hidden="true" />
        <div className={styles.text}>
          <span className={styles.title} title={titleOf(entry)}>{titleOf(entry)}</span>
          <span className={styles.meta}>
            {STATE[state] && <b data-state={state}>{STATE[state]}</b>}
            <TimeAgo ts={entry.at} />
            {entry.sha && <span className="mono">{entry.sha.slice(0, 7)}</span>}
            {!compact && entry.branch && <span className="mono">{entry.branch}</span>}
            {!compact && <span>{TRIGGER[deploy?.triggeredBy ?? revision?.triggeredBy ?? ""] ?? ""}{deploy?.commitAuthor ? `, ${deploy.commitAuthor}` : ""}</span>}
            {notes.length > 0 && <span className={styles.note}>{notes.join(", ")}</span>}
          </span>
        </div>
        <span className={styles.buttons}>
          {state === "running" && <Button type="button" variant="outline" size="sm" onClick={() => openPanel({ mode: "follow", instance })}>Watch it</Button>}
          {entry.restorable && revision && <Button type="button" variant={compact ? "ghost" : "outline"} size="sm" disabled={!!running || instance.paused}
            onClick={() => openPanel({ mode: "rollback", instance, revision })} aria-label={`Restore the version ${revision.commitSha?.slice(0, 7)}`}>Restore</Button>}
          {expandable && <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(!open)} aria-expanded={open}>Log<ChevronDown size={14} className={cn(styles.chevron, open && styles.open)} /></Button>}
        </span>
      </div>
      {open && expandable && (
        <div className={styles.detail}>
          {revision?.blockedReason && <p className={styles.blocked}>{revision.blockedReason}</p>}
          {deploy?.hasLog && <DeployLog deploy={deploy} />}
        </div>
      )}
    </li>
  );
}

function DeployLog({ deploy }: { deploy: ProjectDeploy }) {
  const [log, setLog] = useState<string | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    api.getActionLog(deploy.id, abort.signal).then(setLog).catch(() => { if (!abort.signal.aborted) setLog(""); });
    return () => abort.abort();
  }, [deploy.id]);
  if (log === null) return <Loader size={15} className="spin" aria-label="Loading the log" />;
  if (!log) return <p className={styles.gone}>The log of this deploy is no longer stored.</p>;
  const why = deploy.status === "failed" ? failureLines(log) : [];
  return why.length > 0 ? <>
    <pre className={styles.why}>{why.join("\n")}</pre>
    <details><summary>Full log</summary><pre className={styles.log}>{log}</pre></details>
  </> : <pre className={styles.log}>{log}</pre>;
}
