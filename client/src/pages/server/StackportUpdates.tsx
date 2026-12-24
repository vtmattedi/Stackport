import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpCircle, ExternalLink, Loader, RefreshCw } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { CommitInfo, SelfUpdateStatus } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { useConfirm } from "../../components/ConfirmDialog";
import { formatShortDateTime } from "../../lib/format";
import styles from "./Server.module.scss";

const ACTIVITY_LABEL = {
  running: "Update in progress",
  success: "The last update went well",
  failed: "The last update failed",
  "rolled-back": "The last update did not start, so the old version came back",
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
    return <ul className={styles.commits}>{commits.map((c) => <li key={c.sha}>{commitLink(c)}<span>{c.message}</span>{c.date && <time dateTime={c.date}>{formatShortDateTime(c.date)}</time>}</li>)}</ul>;
  }

  const headline = updating || check.isFetching ? updateStatus : !checkSucceeded ? updateStatus
    : target ? `${targetLabel} is ready to install` : withdrawn ? "This release was withdrawn" : "Stackport is up to date";
  const recheck = () => void check.refetch().then(() => queryClient.invalidateQueries({ queryKey: ["stackport-update-summary"] }));

  return (
    <section className={styles.block} aria-labelledby="updates-heading">
      <header>
        <div role="status">
          <h2 id="updates-heading">{headline}</h2>
          <p>{installed} is installed{comparison?.mode === "branch" && <> from <span className="mono">{comparison.branch}</span></>}{commit && <>, commit {commitLink(commit)}</>}{lastChecked && `. Checked ${formatShortDateTime(lastChecked)}`}.</p>
        </div>
        <div className={styles.tools}>
          <Button variant="outline" type="button" onClick={recheck} disabled={check.isFetching || updating}><RefreshCw size={14} className={check.isFetching ? "spin" : undefined} />Check again</Button>
          {(target || updating) && <Button type="button" onClick={() => void runSelfUpdate()} disabled={updating || check.isFetching || !target}>
            {updating ? <Loader size={14} className="spin" /> : <ArrowUpCircle size={14} />}{updating ? "Updating" : `Update to ${targetLabel}`}</Button>}
        </div>
      </header>
      {withdrawn && <p role="alert" className="text-destructive!">{installed} should not be used any more. {target ? "Update to the newer release." : "Go back to an older one below until a newer release is out."}</p>}
      {!checkSucceeded && !check.isFetching && checkError && <p className="text-destructive!">{checkError}</p>}
      {updateError && <p role="alert" className="text-destructive!">{updateError}</p>}
      {selected && !updating && (
        <div className={styles.setting}>
          <span>{releases.length > 1 ? <label htmlFor="stackport-release">Version to install</label> : selected.tag}<small>Published {formatShortDateTime(selected.publishedAt)}. The database is backed up first, and the old version comes back if the new one does not start.</small></span>
          <span className={styles.tools}>
            {releases.length > 1 && <AppSelect id="stackport-release" value={selected.tag} onValueChange={setSelectedTag} options={releases.map(({ tag }, index) => ({ value: tag, label: index === 0 ? `${tag} (latest)` : tag }))} />}
            {comparison?.releaseUrl && <Button asChild variant="outline"><a href={comparison.releaseUrl + selected.tag} target="_blank" rel="noreferrer">What changed<ExternalLink size={14} /></a></Button>}
          </span>
        </div>
      )}
      {activity && (activity.status === "running" || activity.status === "failed" || activity.output) && (
        <details key={activity.id} open={activity.status === "running"}>
          <summary>{ACTIVITY_LABEL[activity.status]}{activity.target ? ` (${activity.target})` : ""}{activity.startedAt && `, ${formatShortDateTime(activity.startedAt)}`}</summary>
          {activity.output ? <pre className="output-block mt-3">{activity.output}</pre> : <p className="mt-3">No output yet.</p>}
        </details>
      )}
      {!updating && checkSucceeded && comparison.available.length > 0 && (
        <details><summary>{comparison.available.length} new commit{comparison.available.length === 1 ? "" : "s"}</summary>{commitList(comparison.available)}</details>
      )}
      {checkSucceeded && comparison.pending.length > 0 && (
        <details><summary>{comparison.pending.length} commit{comparison.pending.length === 1 ? "" : "s"} waiting for tests</summary>{commitList(comparison.pending)}</details>
      )}
      <details>
        <summary>Go back to an older version</summary>
        <div className="mt-3 grid gap-3">
          {older.length > 0 && <>
            <div className="flex flex-wrap gap-2">
              <AppSelect aria-label="Older version" value={olderSelected?.tag ?? ""} disabled={updating} onValueChange={setOlderTag} options={older.map(({ tag, publishedAt }) => ({ value: tag, label: `${tag}, ${formatShortDateTime(publishedAt)}` }))} />
              <Button variant="outline" type="button" onClick={() => void runSelfUpdate(true)} disabled={updating || check.isFetching || !olderTarget}>Install {olderTarget?.tag}</Button>
            </div>
            <p>Releases before v1.12.0 cannot read this database, so they are not listed.</p>
          </>}
          <p>If the dashboard does not open after an update, run <code>sudo stackport rollback</code> on the server. If that has to bring the old database back too, changes made since the update are lost.</p>
        </div>
      </details>
    </section>
  );
}
