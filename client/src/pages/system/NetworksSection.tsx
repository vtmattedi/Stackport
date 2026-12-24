import { lazy, Suspense, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Loader, Network, RefreshCw, Trash2 } from "lucide-react";
import { api } from "../../api/client";
import type { DockerNetworkInfo, NetworkOwnerKind, NetworkRemoval } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { CheckRow, Field } from "../../components/ui/field";
import { Disclosure } from "../../components/Disclosure";
import { Stack } from "../../components/ui/stack";
import { Hint, Prose } from "../../components/ui/text";
import { SubShellSectionHeader } from "../../components/SubShell";
import { useConfirm } from "../../components/ConfirmDialog";
import { notify } from "../../lib/notify";
import styles from "./NetworksSection.module.scss";

/** Loaded when the map is shown: the graph library is not part of the list view. */
const NetworkMap = lazy(() => import("./networkMap/NetworkMap"));

type View = "map" | "list";
const VIEW_KEY = "stackport.networks.view";

/** The last view chosen on this browser; a narrow screen starts on the list. */
function initialView(): View {
  const stored = window.localStorage.getItem(VIEW_KEY);
  if (stored === "map" || stored === "list") return stored;
  return window.matchMedia("(max-width: 760px)").matches ? "list" : "map";
}

const KIND_LABEL: Record<NetworkOwnerKind, string> = {
  docker: "Docker",
  stackport: "Stackport",
  project: "Project",
  group: "Network group",
  isolated: "Isolated project",
  legacy: "Left by 1.3.0",
  other: "Other",
};

const FILTERS: { value: "all" | NetworkOwnerKind; label: string }[] = [
  { value: "all", label: "All owners" },
  { value: "docker", label: "Docker" },
  { value: "project", label: "Projects" },
  { value: "isolated", label: "Isolated projects" },
  { value: "group", label: "Network groups" },
  { value: "stackport", label: "Stackport" },
  { value: "legacy", label: "Legacy networks" },
  { value: "other", label: "Other" },
];

function OwnerCell({ network }: { network: DockerNetworkInfo }) {
  const { owner } = network;
  return (
    <div className={styles.owner}>
      <span className={`${styles.kind} ${styles[`kind${owner.kind[0].toUpperCase()}${owner.kind.slice(1)}` as keyof typeof styles] ?? ""}`}>{KIND_LABEL[owner.kind]}</span>
      {owner.projectId !== null
        ? <Link to={`/instances/${owner.projectId}`}>{owner.label}</Link>
        : <span className={styles.muted}>{owner.label}</span>}
    </div>
  );
}

/** The pools as short lines: 15 whole /16 ranges from 172.17.0.0 to 172.31.0.0 are one line, not fifteen. */
function summarizePools(pools: { base: string; size: number }[]): string[] {
  const lines: string[] = [];
  for (let i = 0; i < pools.length;) {
    let j = i;
    while (j + 1 < pools.length && pools[j + 1].size === pools[i].size) j += 1;
    const run = pools.slice(i, j + 1);
    lines.push(run.length === 1
      ? `${run[0].base}, in /${run[0].size} networks`
      : `${run.length} ranges from ${run[0].base} to ${run[run.length - 1].base}, one /${run[0].size} network each`);
    i = j + 1;
  }
  return lines;
}

/** The host's network as a map, or as the inventory of Docker networks. */
export function NetworksSection() {
  const [view, setView] = useState<View>(initialView);
  const toggle = (
    <div role="group" aria-label="View" className="flex gap-1">
      {(["map", "list"] as const).map((value) => (
        <Button key={value} type="button" size="xs" variant={view === value ? "default" : "outline"} aria-pressed={view === value}
          onClick={() => { window.localStorage.setItem(VIEW_KEY, value); setView(value); }}>
          {value === "map" ? "Map" : "List"}
        </Button>
      ))}
    </div>
  );

  if (view === "list") return <NetworkList toggle={toggle} />;
  return (
    <>
      <SubShellSectionHeader title="Networks" icon={Network} description="What is connected to what on this host, and every way in from outside." actions={toggle} />
      <Suspense fallback={<Loader size={14} className="spin" />}><NetworkMap /></Suspense>
    </>
  );
}

/** Address capacity and Docker networks on this host. */
function NetworkList({ toggle }: { toggle: React.ReactNode }) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["system", "networks"],
    queryFn: () => api.getNetworks(),
    refetchInterval: 30_000,
    retry: false,
  });
  const [filter, setFilter] = useState<"all" | NetworkOwnerKind>("all");
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState(false);
  const confirm = useConfirm();

  const header = (
    <SubShellSectionHeader
      title="Networks"
      icon={Network}
      description="Docker's networks on this host, who owns each, and how much of Docker's address pool each takes."
      actions={(
        <div className="flex flex-wrap gap-2">
          {toggle}
          <Button type="button" variant="outline" size="xs" onClick={() => void refetch()} disabled={isFetching}>
            <RefreshCw size={13} className={isFetching ? "spin" : undefined} />
            Refresh
          </Button>
        </div>
      )}
    />
  );

  if (error && !data) return <>{header}<Alert variant="destructive"><AlertCircle size={14} /><AlertDescription>{error.message}</AlertDescription></Alert></>;
  if (!data) return <>{header}<Loader size={14} className="spin" /></>;

  const { networks, headroom } = data;
  const shown = networks.filter((n) => (filter === "all" || n.owner.kind === filter) && (!unusedOnly || (n.containers.length === 0 && n.owner.kind !== "docker")));
  const shownRemovable = shown.filter((n) => n.removalBlocker === null);
  const chosen = shownRemovable.filter((n) => selected.has(n.id));

  function endSelection() {
    setSelecting(false);
    setSelected(new Set());
  }

  async function removeChosen() {
    if (removing || chosen.length === 0) return;
    setRemoving(true);
    try {
      if (!(await confirm({
        title: `Remove ${chosen.length} ${chosen.length === 1 ? "network" : "networks"}?`,
        description: "Docker re-creates a stopped project's network when it starts, if an address pool slice is available.",
        body: <ul className={styles.reviewList}>{chosen.map((network) => (
          <li key={network.id}><strong className="mono">{network.name}</strong> · {network.owner.label}</li>
        ))}</ul>,
        confirmLabel: "Remove networks", destructive: true,
      }))) return;
      // The server takes at most 50 names in a call; 1.3.0 left one network per project, so there can be more.
      const results: NetworkRemoval[] = [];
      for (let at = 0; at < chosen.length; at += 50) {
        const batch = chosen.slice(at, at + 50);
        results.push(...(await api.removeNetworks(batch.map((n) => n.name), batch.map((n) => n.id))).results);
      }
      const failed = results.filter((r) => !r.removed);
      const removed = results.length - failed.length;
      if (removed > 0) notify.success(`${removed} ${removed === 1 ? "network" : "networks"} removed.`);
      if (failed.length > 0) notify.error(new Error(failed.map((r) => `${r.name}: ${r.reason ?? "not removed"}`).join("; ")), "Some networks were not removed");
      if (failed.length === 0) endSelection();
      else setSelected(new Set(chosen.filter((n) => failed.some((f) => f.name === n.name)).map((n) => n.id)));
    } catch (err) {
      notify.error(err, "Could not remove the networks");
    } finally {
      setRemoving(false);
      void refetch();
    }
  }
  const counts = (kind: "all" | NetworkOwnerKind) => (kind === "all" ? networks.length : networks.filter((n) => n.owner.kind === kind).length);
  const percent = headroom.capacity > 0 ? Math.min(100, Math.round((headroom.used / headroom.capacity) * 100)) : 0;
  const fillClass = headroom.level === "critical" ? styles.meterFillCritical : headroom.level === "warning" ? styles.meterFillWarning : "";

  return (
    <>
      {header}
      {error && <Alert variant="destructive" className="mb-3"><AlertCircle size={14} /><AlertDescription>Refresh failed. Showing the last network inventory.</AlertDescription></Alert>}
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-title">Address space</div>
        <div className={styles.meter} role="img" aria-label={`${headroom.used} of ${headroom.capacity} address pool slices used`}>
          <div className={`${styles.meterFill} ${fillClass}`} style={{ width: `${percent}%` }} />
        </div>
        <div className={styles.meterText}>
          <span><strong>{headroom.used}</strong> of {headroom.capacity} slices used</span>
          <span><strong>{headroom.free}</strong> {headroom.free === 1 ? "network fits" : "networks fit"} before Docker cannot create another</span>
        </div>
        <Stack gap={2} className="mt-3">
          {!headroom.poolsKnown && <Hint>Capacity is estimated using Docker's default pools.</Hint>}
          {headroom.advice && <Hint>{headroom.advice}</Hint>}
          <Disclosure title="Address pool details and setup">
            <Stack gap={3}>
              <ul className={styles.pools} aria-label="Docker's address pools">
                {summarizePools(headroom.pools).map((line) => <li key={line} className="mono">{line}</li>)}
              </ul>
              <Prose>To enlarge the pool, run the Stackport CLI on the server. Applying a new pool restarts Docker and interrupts running containers.</Prose>
              <code className="mono wrap-anywhere rounded-md border border-border bg-background px-3 py-2 text-xs">sudo stackport network-pool set --base 10.20.0.0/14 --size 24</code>
              <Hint>The example offers 1,024 network slices. Stackport checks for conflicts, previews containers affected by the restart, and asks before applying. Existing networks keep their addresses.</Hint>
            </Stack>
          </Disclosure>
        </Stack>
      </div>

      <section className="card" aria-labelledby="network-inventory-heading">
        <h3 id="network-inventory-heading" className="card-title">Network inventory</h3>
        <div className="form-fields mb-3">
          <Field label="Owner" htmlFor="network-owner">
            <AppSelect id="network-owner" value={filter} disabled={removing}
              options={FILTERS.map(({ value, label }) => ({ value, label: `${label} (${counts(value)})` }))}
              onValueChange={(value) => { setFilter(value as typeof filter); setSelected(new Set()); }} />
          </Field>
          <CheckRow className={styles.unused} control={<Checkbox checked={unusedOnly} disabled={removing}
            onCheckedChange={(checked) => { setUnusedOnly(checked === true); setSelected(new Set()); }} />} title="No containers attached" />
        </div>
        <div className="form-actions mb-3">
          {selecting ? <>
            <Hint role="status">{chosen.length} selected</Hint>
            <Button type="button" variant="outline" size="sm" disabled={removing || shownRemovable.length === 0}
              onClick={() => setSelected(new Set(shownRemovable.map((n) => n.id)))}>Select all eligible shown</Button>
            <Button type="button" variant="destructive" size="sm" disabled={removing || chosen.length === 0} onClick={() => void removeChosen()}>
              {removing ? <Loader size={13} className="spin" /> : <Trash2 size={13} />} Review removal
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={removing} onClick={endSelection}>Cancel selection</Button>
          </> : <>
            <Hint>{shown.length} {shown.length === 1 ? "network" : "networks"}</Hint>
            {shownRemovable.length > 0 && <Button type="button" variant="outline" size="sm" onClick={() => setSelecting(true)}>Select networks</Button>}
          </>}
        </div>
        {shown.length === 0 ? (
          <div className={styles.empty}>No network matches.</div>
        ) : (
          <div className={styles.tableWrap}>
            <table role="table" className={styles.table + " record-table"}>
              <thead><tr><th>Name</th><th>Owner</th><th>Subnet</th><th>Slices</th><th>Containers</th></tr></thead>
              <tbody>
                {shown.map((network) => (
                  <tr key={network.id || network.name}>
                    <td className={styles.name}>
                      {selecting && <label className={styles.networkSelection}>
                        <Checkbox
                          aria-label={`Select ${network.name}`}
                          disabled={network.removalBlocker !== null || removing}
                          title={network.removalBlocker ?? "Nothing is attached: it can be removed"}
                          checked={selected.has(network.id) && network.removalBlocker === null}
                          onCheckedChange={(checked) => setSelected((current) => { const next = new Set(current); if (checked === true) next.add(network.id); else next.delete(network.id); return next; })}
                        />
                      </label>}
                      {network.name}
                      {network.internal && <span className={styles.muted}> (internal)</span>}
                      {selecting && network.removalBlocker && <Hint>{network.removalBlocker}</Hint>}
                    </td>
                    <td data-label="Owner"><OwnerCell network={network} /></td>
                    <td data-label="Subnet" className="mono">{network.subnets.length ? network.subnets.join(", ") : <span className={styles.muted}>none</span>}</td>
                    <td data-label="Slices">{network.slices || <span className={styles.muted} title="Outside Docker's pools: it costs the pool nothing">0</span>}</td>
                    <td data-label="Containers" title={network.containers.map((c) => c.name).join(", ") || undefined}>
                      {network.containers.length || <span className={styles.muted}>none</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
