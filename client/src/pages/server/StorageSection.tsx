import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Eraser, Loader } from "lucide-react";
import { api } from "../../api/client";
import type { DockerStorageThresholds } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { NumberInput } from "../../components/NumberInput";
import { SaveBar } from "../../components/SaveBar";
import { ServiceError } from "../../components/ServiceError";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { useUnsavedChanges } from "../../components/UnsavedChanges";
import { useSystem } from "../../context/SystemContext";
import { memoryBytes } from "../../lib/containers";
import { formatBytes } from "../../lib/format";
import { notify } from "../../lib/notify";
import { DeployFolders } from "./DeployFolders";
import styles from "./Server.module.scss";

const GIB = 1024 ** 3;
const POLICY = ["system", "docker-storage-thresholds"];
/** Docker's own names for what it keeps, in words. */
const KINDS = new Map([["images", "Images"], ["containers", "Containers"], ["local volumes", "Project data"], ["build cache", "Build cache"]]);
const VERDICT = { warning: "Space is running low", critical: "Almost full: builds may fail" } as const;

/** Server > Storage: what fills the disk, what can go, and when to warn. */
export default function StorageSection() {
  const confirm = useConfirm();
  const { system, refreshSystem, pruneDockerCache } = useSystem();
  const [clearing, setClearing] = useState(false);
  const [failure, setFailure] = useState("");
  const docker = system?.docker;
  if (!docker) return <p className={styles.empty}>Loading…</p>;
  if (!docker.available) return <ServiceError service="Docker" reason={docker.reason} />;

  const { storage } = docker;
  const usage = (docker.diskUsage ?? []).map((entry) => ({ ...entry, bytes: memoryBytes(entry.size) ?? 0 }));
  const top = Math.max(1, ...usage.map(({ bytes }) => bytes));
  const used = storage?.totalBytes && storage.freeBytes != null ? 100 * (1 - storage.freeBytes / storage.totalBytes) : null;
  const level = storage?.state === "warning" || storage?.state === "critical" ? storage.state : undefined;

  async function clearCache(reclaimable: string) {
    if (!(await confirm({ title: "Clear the build cache?", description: `Frees about ${reclaimable.split(" ")[0]}. The next build of each project takes longer. Nothing that runs is touched.`, confirmLabel: "Clear cache", destructive: true }))) return;
    setClearing(true);
    setFailure("");
    try {
      const result = await pruneDockerCache();
      if (!result?.ok) setFailure(result?.log || "Docker gave no reason.");
      refreshSystem();
    } finally {
      setClearing(false);
    }
  }

  return (
    <>
      <section className={styles.block} aria-labelledby="disk-heading">
        <header><div><h2 id="disk-heading">{storage?.freeBytes != null ? `${formatBytes(storage.freeBytes)} free` : "Free space is not known"}{storage?.totalBytes != null && ` of ${formatBytes(storage.totalBytes)}`}</h2>
          {level && <p style={{ color: `var(--${level === "critical" ? "danger" : "warning"})` }}>{VERDICT[level]}. Clearing the build cache is the quickest way to make room.</p>}</div></header>
        {used !== null && <div className={styles.meter} data-level={level} role="img" aria-label={`${Math.round(used)}% of the disk is used`}><i style={{ width: `${used}%` }} /></div>}
        <div>
          {usage.length === 0 ? <p>Docker did not say what it uses.</p> : usage.map((entry) => {
            const cache = entry.type.toLowerCase() === "build cache";
            const free = memoryBytes(entry.reclaimable);
            return (
              <div key={entry.type} className={styles.diskRow}>
                <span>{KINDS.get(entry.type.toLowerCase()) ?? entry.type}</span>
                <span className={styles.meter} style={{ "--c": "#c28cf0" } as React.CSSProperties}><i style={{ width: `${(entry.bytes / top) * 100}%` }} /></span>
                <b>{entry.size}</b>
                <span>{free ? `${entry.reclaimable.split(" ")[0]} not in use` : "All in use"}</span>
                <span className={styles.tools}>{cache && <Button type="button" variant="outline" size="sm" disabled={clearing || !free} onClick={() => void clearCache(entry.reclaimable)}>{clearing ? <Loader size={14} className="spin" /> : <Eraser size={14} />}Clear</Button>}</span>
              </div>
            );
          })}
        </div>
        {failure && <div role="alert"><p className="text-destructive!">The build cache was not cleared.</p><details><summary>Details</summary><pre className="output-block">{failure}</pre></details></div>}
      </section>
      <WarningLevels />
      <DeployFolders />
    </>
  );
}

function WarningLevels() {
  const queries = useQueryClient();
  const { refreshSystem } = useSystem();
  const query = useQuery({ queryKey: POLICY, queryFn: api.getDockerStorageThresholds });
  const [draft, setDraft] = useState<DockerStorageThresholds | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const policy = draft ?? query.data;
  const changed = !!draft && !!query.data && JSON.stringify(draft) !== JSON.stringify(query.data);
  useUnsavedChanges(changed);

  async function save() {
    if (!draft) return;
    setSaving(true);
    setError("");
    try {
      queries.setQueryData(POLICY, await api.updateDockerStorageThresholds(draft));
      setDraft(null);
      refreshSystem();
      notify.success("Warning levels saved.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The levels could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={styles.block} aria-labelledby="levels-heading">
      <header><div><h2 id="levels-heading">When space runs low</h2><p>Below the second level, Stackport clears the build cache by itself before the next build.</p></div></header>
      {!policy ? <p>{query.error ? query.error.message : "Loading…"}</p> : (
        <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
          <Field label="Warn below" htmlFor="storage-warn" hint={`Or below ${policy.warningFreePct}% free.`}>
            <NumberInput id="storage-warn" min={0} step={0.5} suffix="GiB" value={policy.warningFreeBytes / GIB} disabled={saving} onValueChange={(value) => setDraft({ ...policy, warningFreeBytes: Math.round((value ?? 0) * GIB) })} />
          </Field>
          <Field label="Clear the cache below" htmlFor="storage-critical" hint={`Or below ${policy.criticalFreePct}% free.`}>
            <NumberInput id="storage-critical" min={0} step={0.5} suffix="GiB" value={policy.criticalFreeBytes / GIB} disabled={saving} onValueChange={(value) => setDraft({ ...policy, criticalFreeBytes: Math.round((value ?? 0) * GIB) })} />
          </Field>
        </div>
      )}
      <SaveBar shown={changed} saving={saving} error={error} onSave={() => void save()} onDiscard={() => { setDraft(null); setError(""); }} />
    </section>
  );
}
