import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader, GitPullRequestArrow, Boxes, RefreshCw, GitBranch } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { CommitInfo, SelfUpdateStatus } from "../../api/types";
import { Disclosure } from "../../components/Disclosure";
import { useConfirm } from "../../components/ConfirmDialog";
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

const PHASE_LABEL = {
  preparing: "Preparing the update",
  backup: "Backing up the database",
  switching: "Switching versions",
  verifying: "Checking the new version",
  rollback: "Restoring the previous version",
} satisfies Record<NonNullable<SelfUpdateStatus["phase"]>, string>;

export default function StackportUpdates() {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const version = useQuery({ queryKey: ["stackport-version"], queryFn: api.getVersion });
  const check = useQuery({
    queryKey: ["stackport-update-check"], queryFn: api.checkAppUpdate, retry: false, refetchOnWindowFocus: false,
  });
  const [activity, setActivity] = useState<SelfUpdateStatus | null>(null);
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState("");
  const [selectedTag, setSelectedTag] = useState("");
  const [olderTag, setOlderTag] = useState("");
  const [reconnecting, setReconnecting] = useState(false);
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
        setReconnecting(false);
        if (status?.id === id) {
          setActivity(status);
          if (status.status !== "running") {
            setUpdating(false);
            void version.refetch();
            void check.refetch().then(() => queryClient.invalidateQueries({ queryKey: ["stackport-update-summary"] }));
            return;
          }
        }
      } catch { if (mounted.current) setReconnecting(true); }
      await new Promise(resolve => setTimeout(resolve, 3_000));
    }
    if (!mounted.current) return;
    setUpdating(false);
    setUpdateError("The update is still unconfirmed. Reload this page to check its status.");
  }

  async function runSelfUpdate(downgrade = false) {
    const chosen = downgrade ? olderTarget : target;
    if (!checkSucceeded || !chosen) return;
    if (downgrade && !await confirm({
      title: `Go back to ${chosen.tag}?`,
      description: `Installed version is ${installed}. Stackport will back up its database, then install the older release. Releases from v1.12.0 on only add to the database, so ${chosen.tag} can still read it, but settings introduced by newer versions are ignored until you update again. The dashboard may briefly disconnect. A failed health check restores the current version.`,
      confirmLabel: "Install older version",
    })) return;
    if (!downgrade && !await confirm({
      title: `Install ${targetLabel}?`,
      description: `Installed version is ${installed}. Stackport will back up its database before switching. The dashboard may briefly disconnect. A failed health check triggers recovery of the previous version.`,
      confirmLabel: "Install update",
    })) return;
    setUpdating(true);
    setUpdateError("");
    try {
      const status = await api.runSelfUpdate(downgrade ? { ...chosen, downgrade: true } : chosen);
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
  const releases = checkSucceeded ? comparison.releases : [];
  const selected = releases.find((release) => release.tag === selectedTag) ?? releases[0];
  const older = checkSucceeded ? comparison.downgrades ?? [] : [];
  const olderSelected = older.find((release) => release.tag === olderTag) ?? older[0];
  const olderTarget = olderSelected ? { sha: olderSelected.sha, tag: olderSelected.tag } : null;
  const branchTarget = checkSucceeded && comparison.mode === "branch" ? comparison.available[0] : null;
  const target = selected ? { sha: selected.sha, tag: selected.tag } : branchTarget ? { sha: branchTarget.sha } : null;
  const targetLabel = selected?.tag ?? branchTarget?.shortSha;
  const installed = comparison?.installedRelease?.tag ?? (version.data ? `v${version.data.version}` : "Unavailable");
  const withdrawn = comparison?.installedRelease?.withdrawn;
  const updateStatus = updating ? (reconnecting ? "Waiting for Stackport to reconnect…" :
    activity?.phase ? PHASE_LABEL[activity.phase] : "Updating Stackport…") :
    check.isFetching ? "Checking for updates…" : !checkSucceeded ? "Could not check for updates" :
      target ? "Update available" : withdrawn ? "No replacement available" : "Up to date";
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
      <h2 className="card-title"><Boxes size={13} />Stackport updates</h2>
      <div className={styles.versionCurrent}>
        <span>Installed version</span>
        <strong>{installed}</strong>
        <div className={styles.versionMeta}>
          {comparison?.mode === "branch" && <span className={styles.versionBranch}><GitBranch size={11} />{comparison.branch}</span>}
          {commit && commitLink(commit)}
          {commit?.message && <span className={styles.versionMessage} title={commit.message}>{commit.message}</span>}
          {commit?.date && <span>{formatShortDateTime(commit.date)}</span>}
        </div>
      </div>
      {withdrawn && <div role="alert" className="alert alert-error">The installed release has been withdrawn and is not suited for use. Update to a newer release, or go back to an older one under "Install an older version".</div>}
      <div role="status" className="min-w-0">
        <strong className="text-sm">{updateStatus}</strong>
        {lastChecked && <Hint>Last check {formatShortDateTime(lastChecked)}</Hint>}
        {!checkSucceeded && !check.isFetching && checkError && <Hint>{checkError}</Hint>}
      </div>
      {updateError && <div role="alert" className="alert alert-error">{updateError}</div>}
      {selected && !updating && (
        <Stack gap={2}>
          <label htmlFor="stackport-release-select">Available version</label>
          <select id="stackport-release-select" value={selected.tag} onChange={(event) => setSelectedTag(event.target.value)}>
            {releases.map((release, index) => <option key={release.tag} value={release.tag}>
              {release.tag}{index === 0 ? " (recommended)" : ""}
            </option>)}
          </select>
          <Hint>Published {selected.publishedAt}</Hint>
          {comparison?.releaseUrl && <a href={comparison.releaseUrl + selected.tag} target="_blank" rel="noreferrer">View changes on GitHub</a>}
        </Stack>
      )}
      <div className={cn("row-actions", styles.versionActions)}>
        <Button type="button" onClick={() => void runSelfUpdate()}
          disabled={updating || check.isFetching || !target}>
          {updating ? <Loader size={13} className="spin" /> : <GitPullRequestArrow size={13} />}
          {targetLabel ? `Review update to ${targetLabel}` : "Review update"}
        </Button>
        <Button variant="outline" type="button" onClick={() => void check.refetch().then(() => queryClient.invalidateQueries({ queryKey: ["stackport-update-summary"] }))} disabled={check.isFetching || updating}>
          <RefreshCw size={13} className={check.isFetching ? "spin" : undefined} />
          Check for updates
        </Button>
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
        <Disclosure key={activity.id} title={`${ACTIVITY_LABEL[activity.status]}${activity.target ? ` · ${activity.target}` : ""}`} defaultOpen={activity.status === "running"}
          meta={activity.startedAt && formatShortDateTime(activity.startedAt)}>
          {activity.output ? <pre className={styles.updateOutput}>{activity.output}</pre> : <Hint>No output yet.</Hint>}
        </Disclosure>
      )}
      {older.length > 0 && !updating && (
        <Disclosure title="Install an older version">
          <Stack gap={2}>
            <Hint>Go back to an earlier published release, for example when the installed one is withdrawn or causing problems. Only v1.12.0 and later are offered, because older releases cannot read this database.</Hint>
            <label htmlFor="stackport-older-release-select">Older version</label>
            <select id="stackport-older-release-select" value={olderSelected?.tag ?? ""} onChange={(event) => setOlderTag(event.target.value)}>
              {older.map((release) => <option key={release.tag} value={release.tag}>{release.tag}</option>)}
            </select>
            {olderSelected && <Hint>Published {olderSelected.publishedAt}</Hint>}
            <div className="row-actions">
              <Button variant="outline" type="button" onClick={() => void runSelfUpdate(true)} disabled={updating || check.isFetching || !olderTarget}>
                {olderTarget ? `Review downgrade to ${olderTarget.tag}` : "Review downgrade"}
              </Button>
            </div>
          </Stack>
        </Disclosure>
      )}
      <Disclosure title="Restore the previous version">
        <Hint>Run <code>sudo stackport rollback</code> on the host. If recovery needs the pre-update database snapshot, changes made after that snapshot are lost.</Hint>
      </Disclosure>
    </Stack>
  </section>;
}
