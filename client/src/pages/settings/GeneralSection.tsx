import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader, GitPullRequestArrow, Boxes, RefreshCw, GitBranch } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { CommitInfo, SelfUpdateStatus } from "../../api/types";
import { Disclosure } from "../../components/Disclosure";
import { Stack } from "../../components/ui/stack";
import { Hint } from "../../components/ui/text";
import { formatShortDateTime } from "../../lib/format";
import { cn } from "../../lib/utils";
import styles from "../Settings.module.scss";

const ACTIVITY_LABEL = {
  running: "Update in progress",
  success: "Previous update succeeded",
  failed: "Previous update failed",
  "rolled-back": "Previous version restored",
} satisfies Record<SelfUpdateStatus["status"], string>;

export default function GeneralSection() {
  const version = useQuery({ queryKey: ["stackport-version"], queryFn: api.getVersion });
  const check = useQuery({
    queryKey: ["stackport-update-check"], queryFn: api.checkAppUpdate, retry: false, refetchOnWindowFocus: false,
  });
  const [activity, setActivity] = useState<SelfUpdateStatus | null>(null);
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState("");
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    void api.getSelfUpdateStatus().then((status) => {
      if (cancelled || !status) return;
      setActivity(status);
      if (status.status === "running") {
        setUpdating(true);
        void monitorUpdate(status.id);
      }
    }).catch(() => {});
    return () => { cancelled = true; mounted.current = false; };
  }, []);

  async function monitorUpdate(id: string) {
    const deadline = Date.now() + 30 * 60_000;
    while (mounted.current && Date.now() < deadline) {
      try {
        const status = await api.getSelfUpdateStatus();
        if (!mounted.current) return;
        if (status?.id === id) {
          setActivity(status);
          if (status.status !== "running") {
            setUpdating(false);
            void version.refetch();
            void check.refetch();
            return;
          }
        }
      } catch { /* Stackport can be unreachable while it restarts. */ }
      await new Promise(resolve => setTimeout(resolve, 3_000));
    }
    if (!mounted.current) return;
    setUpdating(false);
    setUpdateError("The update is still unconfirmed. Reload this page to check its status.");
  }

  async function runSelfUpdate() {
    setUpdating(true);
    setUpdateError("");
    try {
      const status = await api.runSelfUpdate();
      if (!mounted.current) return;
      setActivity(status);
      await monitorUpdate(status.id);
    } catch (error) {
      if (!mounted.current) return;
      setUpdating(false);
      setUpdateError(error instanceof ApiError ? error.message : "Failed to start update");
    }
  }

  const comparison = check.data;
  const commit = version.data?.commit ?? comparison?.current ?? null;
  const checkSucceeded = !check.isError && comparison?.ok === true;
  const upToDate = checkSucceeded && comparison.available.length === 0;
  const updateStatus = updating ? "Updating Stackport…" : check.isFetching ? "Checking for updates…" :
    !checkSucceeded ? "Could not check for updates" : upToDate ? "Up to date" : "Update available";
  const checkError = check.error?.message ?? comparison?.error;
  const lastChecked = check.isError ? new Date(check.errorUpdatedAt).toISOString() : comparison?.checkedAt;

  function commitLink(c: CommitInfo) {
    return comparison?.commitUrl
      ? <a href={comparison.commitUrl + c.sha} target="_blank" rel="noreferrer"><code>{c.shortSha}</code></a>
      : <code>{c.shortSha}</code>;
  }

  function commitList(commits: CommitInfo[]) {
    return <ul className={styles.commitList}>
      {commits.map(c => (
        <li key={c.sha}>
          {commitLink(c)}
          <span className={styles.commitMessage} title={c.message}>{c.message}</span>
          {c.date && <span className={styles.commitDate}>{formatShortDateTime(c.date)}</span>}
        </li>
      ))}
    </ul>;
  }

  return <section className="card" aria-label="Stackport updates">
    <Stack gap={3}>
      <div className="card-title"><Boxes size={13} />Version control</div>
      <div className={styles.versionCurrent}>
        <span>Installed version</span>
        <strong>{version.data ? `v${version.data.version}` : "Unavailable"}</strong>
        <div className={styles.versionMeta}>
          {comparison?.branch && <span className={styles.versionBranch}><GitBranch size={11} />{comparison.branch}</span>}
          {commit && commitLink(commit)}
          {commit?.message && <span className={styles.versionMessage} title={commit.message}>{commit.message}</span>}
          {commit?.date && <span>{formatShortDateTime(commit.date)}</span>}
        </div>
      </div>
      <div role="status" className="min-w-0">
        <strong className="text-sm">{updateStatus}</strong>
        {lastChecked && <Hint>Last check {formatShortDateTime(lastChecked)}</Hint>}
        {!checkSucceeded && !check.isFetching && checkError && <Hint>{checkError}</Hint>}
      </div>
      {updateError && <div role="alert" className="alert alert-error">{updateError}</div>}
      <div className={cn("row-actions", styles.versionActions)}>
        <button className="btn btn-primary" type="button" onClick={() => void runSelfUpdate()}
          disabled={updating || check.isFetching || upToDate}>
          {updating ? <Loader size={13} className="spin" /> : <GitPullRequestArrow size={13} />}
          Update Stackport
        </button>
        <button className="btn btn-ghost" type="button" onClick={() => void check.refetch()} disabled={check.isFetching || updating}>
          <RefreshCw size={13} className={check.isFetching ? "spin" : undefined} />
          Check for updates
        </button>
      </div>
      <Hint>Stackport backs up the database before switching versions and rolls back if the new version fails its health checks.</Hint>
      {!updating && !check.isFetching && checkSucceeded && comparison.available.length > 0 && (
        <Disclosure title={`${comparison.available.length} available commit${comparison.available.length === 1 ? "" : "s"}`}>
          {commitList(comparison.available)}
        </Disclosure>
      )}
      {checkSucceeded && comparison.pending.length > 0 && (
        <Disclosure title={`${comparison.pending.length} pending commit${comparison.pending.length === 1 ? "" : "s"} on main`}>
          <Stack gap={3}>
            <Hint>These reach <code>{comparison.branch}</code> after CI and upgrade tests pass.</Hint>
            {commitList(comparison.pending)}
          </Stack>
        </Disclosure>
      )}
      {activity && (
        <Disclosure key={activity.id} title={ACTIVITY_LABEL[activity.status]} defaultOpen={activity.status === "running"}
          meta={activity.startedAt && formatShortDateTime(activity.startedAt)}>
          {activity.output ? <pre className={styles.updateOutput}>{activity.output}</pre> : <Hint>No output yet.</Hint>}
        </Disclosure>
      )}
    </Stack>
  </section>;
}
