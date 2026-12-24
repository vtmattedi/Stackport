import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Loader, Save, Trash2 } from "lucide-react";
import { api } from "../../api/client";
import type { DockerStorageThresholds } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { NumberInput } from "../../components/NumberInput";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Hint, Prose } from "../../components/ui/text";
import { useSystem } from "../../context/SystemContext";
import { formatBytes } from "../../lib/format";
import { notify } from "../../lib/notify";
import { OutputBlock } from "../../components/OutputBlock";

const GIB = 1024 ** 3;
const thresholdsKey = ["system", "docker-storage-thresholds"];

export default function StorageSection() {
  const confirm = useConfirm();
  const queries = useQueryClient();
  const { system, refreshSystem: refresh, pruneDockerCache } = useSystem();
  const thresholds = useQuery({ queryKey: thresholdsKey, queryFn: api.getDockerStorageThresholds });
  const [draft, setDraft] = useState<DockerStorageThresholds | null>(null);
  const [saving, setSaving] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [pruneResult, setPruneResult] = useState<{ ok: boolean; output: string } | null>(null);
  const policy = draft ?? thresholds.data;
  const storage = system?.docker?.storage;
  const usage = system?.docker?.diskUsage ?? [];
  const cache = usage.find(({ type }) => type.toLowerCase() === "build cache");

  async function prune() {
    setPruning(true);
    try {
      if (!(await confirm({
        title: "Prune unused build cache?",
        description: "Docker removes unused build cache. Later builds may take longer.",
        body: <div className="grid gap-1">
          <Hint>Current reclaimable build cache: {cache?.reclaimable ?? "Unknown"}</Hint>
          <Hint>Scope: Docker build cache only.</Hint>
        </div>,
        confirmLabel: "Prune build cache", destructive: true,
      }))) return;
      setPruneResult(null);
      const final = await pruneDockerCache();
      setPruneResult(final ? { ok: final.ok ?? false, output: final.log } : { ok: false, output: "Could not start pruning." });
      refresh();
    } finally {
      setPruning(false);
    }
  }

  async function savePolicy() {
    if (!draft || saving) return;
    setSaving(true);
    try {
      const result = await api.updateDockerStorageThresholds(draft);
      queries.setQueryData(thresholdsKey, result);
      setDraft(null);
      refresh();
      notify.success("Storage policy saved.");
    } catch (error) {
      notify.error(error, "Could not save the storage policy");
    } finally {
      setSaving(false);
    }
  }

  return <>
    <section className="card" aria-labelledby="docker-disk-heading">
      <h3 id="docker-disk-heading" className="card-title">Disk usage</h3>
      {storage && storage.state !== "unknown" && <p className="mb-3 text-sm">
        <strong>{storage.freeBytes == null ? "Unknown space" : formatBytes(storage.freeBytes)} free</strong>
        {storage.totalBytes != null && " of " + formatBytes(storage.totalBytes)}
        {" · "}{storage.state}
      </p>}
      {storage?.state === "critical" && <Alert variant="destructive" className="mb-3">
        <AlertCircle size={14} /><AlertDescription>Storage is critical. New builds clear unused build cache first and proceed once enough space is available.</AlertDescription>
      </Alert>}
      {usage.length === 0 ? <Hint>No disk usage data.</Hint> : (
        <div className="table-wrap">
          <table className="record-table" role="table">
            <thead><tr><th>Type</th><th>Total</th><th>Active</th><th>Size</th><th>Reclaimable</th></tr></thead>
            <tbody>{usage.map((entry) => (
              <tr key={entry.type}>
                <td>{entry.type}</td>
                <td data-label="Total">{entry.totalCount}</td>
                <td data-label="Active">{entry.active}</td>
                <td data-label="Size" className="mono">{entry.size}</td>
                <td data-label="Reclaimable" className="mono">{entry.reclaimable}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>

    <section className="card" aria-labelledby="storage-policy-heading">
      <h3 id="storage-policy-heading" className="card-title">Storage policy</h3>
      {thresholds.error && !policy ? <div className="form-actions">
        <Hint>Could not load storage thresholds.</Hint>
        <Button type="button" size="sm" variant="outline" onClick={() => void thresholds.refetch()}>Retry</Button>
      </div> : !policy ? <Hint role="status">Loading storage thresholds…</Hint> : (
        <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void savePolicy(); }}>
          <Prose>Stackport warns below the warning threshold and tries to reclaim build cache below the critical threshold.</Prose>
          <div className="form-fields">
            <Field label="Warn below" htmlFor="storage-warn" hint={policy.warningFreePct + "% free also triggers a warning."}>
              <NumberInput id="storage-warn" min={0} step={0.5} suffix="GiB" value={policy.warningFreeBytes / GIB}
                disabled={saving} onValueChange={(value) => setDraft({ ...policy, warningFreeBytes: Math.round((value ?? 0) * GIB) })} />
            </Field>
            <Field label="Critical below" htmlFor="storage-critical" hint={policy.criticalFreePct + "% free also triggers cleanup."}>
              <NumberInput id="storage-critical" min={0} step={0.5} suffix="GiB" value={policy.criticalFreeBytes / GIB}
                disabled={saving} onValueChange={(value) => setDraft({ ...policy, criticalFreeBytes: Math.round((value ?? 0) * GIB) })} />
            </Field>
          </div>
          <div className="form-actions">
            <Button type="submit" size="sm" disabled={saving || !draft}>
              {saving ? <Loader size={13} className="spin" /> : <Save size={13} />} Save storage policy
            </Button>
            {draft && <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => setDraft(null)}>Reset changes</Button>}
          </div>
        </form>
      )}
    </section>

    <section className="card" aria-labelledby="docker-cleanup-heading">
      <h3 id="docker-cleanup-heading" className="card-title">Build cache cleanup</h3>
      <Prose>Review the reclaimable cache before removing unused build data.</Prose>
      <div className="form-actions mt-3">
        <Button type="button" variant="outline" size="sm" disabled={pruning} onClick={() => void prune()}>
          {pruning ? <Loader size={13} className="spin" /> : <Trash2 size={13} />} Review build cache cleanup
        </Button>
      </div>
      {pruneResult && <OutputBlock output={pruneResult.output} ok={pruneResult.ok} onDismiss={() => setPruneResult(null)} />}
    </section>
  </>;
}
