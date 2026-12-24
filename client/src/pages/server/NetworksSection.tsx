import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader, Search, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { DockerNetworkInfo, NetworkHeadroom, NetworkOwnerKind, NetworkRemoval } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Segmented } from "../../components/ui/segmented";
import { useLocalStorageState } from "../../hooks/useLocalStorageState";
import { notify } from "../../lib/notify";
import listStyles from "../projects/ProjectList.module.scss";
import { NetworkMap } from "./networkMap/NetworkMap";
import styles from "./Server.module.scss";

const OWNER: Record<NetworkOwnerKind, string> = {
  docker: "Part of Docker", stackport: "Stackport itself", project: "Project", group: "Shared by a network group",
  isolated: "Isolated project", legacy: "Left by Stackport 1.3.0", other: "Not Stackport's",
};
const FILTERS = [{ value: "all", label: "All" }, { value: "projects", label: "Projects" }, { value: "groups", label: "Groups" }, { value: "unused", label: "Unused" }] as const;
type Filter = (typeof FILTERS)[number]["value"];

function inFilter(network: DockerNetworkInfo, filter: Filter): boolean {
  if (filter === "projects") return network.owner.kind === "project" || network.owner.kind === "isolated";
  if (filter === "groups") return network.owner.kind === "group";
  if (filter === "unused") return network.containers.length === 0 && network.owner.kind !== "docker";
  return true;
}

const VIEWS = [{ value: "map", label: "Map" }, { value: "list", label: "Networks" }] as const;

/** Server > Network: what is connected to what, or Docker's networks one by one. The last view chosen stays. */
export function NetworksSection() {
  const [stored, setView] = useLocalStorageState<string>("stackport.server.network", "map");
  const view = stored === "list" ? "list" : "map";
  const toggle = <Segmented label="View" value={view} onChange={setView} options={VIEWS} />;
  return view === "map" ? <><HeadroomWarning /><NetworkMap actions={toggle} /></> : <NetworkList toggle={toggle} />;
}

/** The map leaves the count of free networks to the list, unless they are running out. */
function HeadroomWarning() {
  const { data } = useQuery({ queryKey: ["system", "network-headroom"], queryFn: () => api.getNetworkHeadroom(), refetchInterval: 60_000, retry: false });
  return data && data.level !== "ok" ? <Headroom headroom={data} /> : null;
}

/** How many more networks fit, and the ones there are. */
function NetworkList({ toggle }: { toggle: React.ReactNode }) {
  const { data, error, refetch } = useQuery({ queryKey: ["system", "networks"], queryFn: () => api.getNetworks(), refetchInterval: 30_000, retry: false });
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [removing, setRemoving] = useState(false);
  const confirm = useConfirm();

  if (!data) return <><div className={listStyles.toolbar}>{toggle}</div>{error
    ? <Alert variant="destructive"><AlertDescription>The networks could not be read: {error.message}</AlertDescription></Alert>
    : <p className={styles.empty}>Loading…</p>}</>;
  const { networks, headroom } = data;
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = networks.filter((network) => inFilter(network, filter) && words.every((word) => `${network.name} ${network.owner.label} ${network.subnets.join(" ")} ${network.containers.map(({ name }) => name).join(" ")}`.toLowerCase().includes(word)));
  const removable = shown.filter(({ removalBlocker }) => removalBlocker === null);

  async function remove(chosen: DockerNetworkInfo[]) {
    const one = chosen.length === 1 ? chosen[0]!.name : null;
    if (!(await confirm({
      title: one ? `Remove the network ${one}?` : `Remove ${chosen.length} unused networks?`,
      description: "Nothing is attached now. Docker makes a stopped project's network again when the project starts.",
      body: one ? undefined : <ul className="max-h-60 overflow-auto text-sm">{chosen.map((network) => <li key={network.id}><span className="mono">{network.name}</span> <span className="text-[var(--dim)]">{network.owner.label}</span></li>)}</ul>,
      confirmLabel: one ? "Remove network" : "Remove networks", destructive: true,
    }))) return;
    setRemoving(true);
    try {
      // The server takes at most 50 names in a call; 1.3.0 left one network per project, so there can be more.
      const results: NetworkRemoval[] = [];
      for (let at = 0; at < chosen.length; at += 50) {
        const batch = chosen.slice(at, at + 50);
        results.push(...(await api.removeNetworks(batch.map(({ name }) => name), batch.map(({ id }) => id))).results);
      }
      const failed = results.filter((result) => !result.removed);
      if (results.length > failed.length) notify.success(one ? `${one} removed.` : `${results.length - failed.length} networks removed.`);
      if (failed.length > 0) notify.error(new Error(failed.map(({ name, reason }) => `${name}: ${reason ?? "not removed"}`).join("; ")), "Some networks were not removed");
    } catch (failure) {
      notify.error(failure, "The networks could not be removed");
    } finally {
      setRemoving(false);
      void refetch();
    }
  }

  return (
    <>
      {error && <Alert variant="destructive"><AlertDescription>Could not refresh. This is the last list that loaded.</AlertDescription></Alert>}
      <Headroom headroom={headroom} />
      <div>
        <div className={listStyles.toolbar}>
          {toggle}
          <div className={listStyles.search}><Search size={15} aria-hidden="true" /><Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Search networks" placeholder="Search network, project or address" /></div>
          <Segmented label="Show" value={filter} onChange={setFilter} options={FILTERS.map((option) => ({ ...option, count: networks.filter((network) => inFilter(network, option.value)).length }))} />
          {filter === "unused" && removable.length > 1 && <div className={listStyles.more}><Button type="button" variant="outline-destructive" disabled={removing} onClick={() => void remove(removable)}>
            {removing ? <Loader size={14} className="spin" /> : <Trash2 size={14} />}Remove {removable.length} unused</Button></div>}
        </div>
        {shown.length === 0 ? <p className={styles.empty}>{filter === "unused" && !search ? "Every network is in use." : "Nothing matches."}</p> : (
          <div className={styles.list}><ul>{shown.map((network) => (
            <li key={`${network.id}:${network.name}`} className={styles.network}>
              <span><span className="mono">{network.name}</span>{network.internal && <small>No way out to the internet</small>}</span>
              <span>{network.owner.projectId !== null ? <Link className="ext-link" to={`/instances/${network.owner.projectId}`}>{network.owner.label}</Link> : network.owner.label}<small>{OWNER[network.owner.kind]}</small></span>
              <span className="mono">{network.subnets.join(", ") || <span className={styles.dim}>No address range</span>}</span>
              <span title={network.containers.map(({ name }) => name).join(", ") || undefined}>{network.containers.length ? `${network.containers.length} container${network.containers.length === 1 ? "" : "s"}` : <span className={styles.dim}>Unused</span>}</span>
              {network.removalBlocker === null ? <Button type="button" variant="ghost" size="icon" disabled={removing} aria-label={`Remove ${network.name}`} title="Remove" onClick={() => void remove([network])}><Trash2 size={15} /></Button> : <span />}
            </li>
          ))}</ul></div>
        )}
      </div>
    </>
  );
}

function Headroom({ headroom }: { headroom: NetworkHeadroom }) {
  const used = headroom.capacity > 0 ? Math.min(100, (headroom.used / headroom.capacity) * 100) : 0;
  return (
    <section className={styles.block} aria-labelledby="headroom-heading">
      <header><div><h2 id="headroom-heading">Room for {headroom.free} more network{headroom.free === 1 ? "" : "s"}</h2><p>Each project takes at least one, and Docker has {headroom.capacity} to give out{headroom.poolsKnown ? "" : ", going by its defaults"}. At zero, new projects cannot start.</p></div></header>
      <div className={styles.meter} data-level={headroom.level} role="img" aria-label={`${headroom.used} of ${headroom.capacity} used`}><i style={{ width: `${used}%` }} /></div>
      {headroom.advice && <p>{headroom.advice}</p>}
      <details open={headroom.level === "critical"}>
        <summary>Make room for more</summary>
        <div className="mt-3 grid gap-3">
          <p>Run this on the server. It checks for conflicts, lists the containers it restarts, and asks before it changes anything. The example makes room for 1,024 networks.</p>
          <pre className="output-block">sudo stackport network-pool set --base 10.20.0.0/14 --size 24</pre>
          <p>Address ranges in use now: <span className="mono">{headroom.pools.map(({ base, size }) => `${base} in /${size}`).join(", ")}</span></p>
        </div>
      </details>
    </section>
  );
}
