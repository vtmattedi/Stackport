import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Link2, Network } from "lucide-react";
import type { PeerGrant, StatusSummary } from "../../api/types";
import { TimeAgo } from "../../components/TimeAgo";
import { MovesPanel } from "./MovesPanel";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { api } from "../../api/client";
import { formatRate } from "../../lib/format";
import { queryKeys } from "../../lib/queryKeys";
import { PEER_STATE } from "../../lib/peerState";
import { usePeers } from "../../lib/usePeers";

const pct = (value: number | null | undefined): string => (value === null || value === undefined ? "Unavailable" : `${value.toFixed(0)}%`);

function Numbers({ summary, grants }: { summary: StatusSummary | null; grants?: PeerGrant[] }) {
  const canReadHost = !grants || grants.includes("host:read");
  const canReadProjects = !grants || grants.includes("projects:read");
  const host = summary?.host;
  const hostUnavailable = canReadHost ? "Unavailable" : "Access limited";
  const projectCounts = summary?.projects;
  const issues = projectCounts ? projectCounts.down + projectCounts.problem : 0;
  return (
    <>
      <td data-label="CPU" className="px-3 py-2.5">{canReadHost ? pct(host?.cpuPercent) : hostUnavailable}</td>
      <td data-label="Memory" className="px-3 py-2.5">{canReadHost ? pct(host?.memPercent) : hostUnavailable}</td>
      <td data-label="Disk" className="px-3 py-2.5">{canReadHost ? pct(host?.diskUsedPct) : hostUnavailable}</td>
      <td data-label="Network" className="px-3 py-2.5">{canReadHost && host && host.netRxBps !== null && host.netTxBps !== null ? `↓ ${formatRate(host.netRxBps)} ↑ ${formatRate(host.netTxBps)}` : hostUnavailable}</td>
      <td data-label="Projects" className="px-3 py-2.5">{canReadProjects ? projectCounts ? <>
        <span>{projectCounts.ready}/{projectCounts.total} ready</span>
        {issues > 0 && <span className="block text-xs text-[var(--dim)]">{issues} need attention</span>}
        {!!summary?.runningActions && <span className="block text-xs text-[var(--dim)]">{summary.runningActions} running actions</span>}
      </> : "Unavailable" : "Access limited"}</td>
      <td data-label="Alerts" className="px-3 py-2.5">{!canReadHost && !canReadProjects ? "Access limited" : !summary ? "Unavailable" : summary.alerts.total === 0 ? "None reported" : <Badge variant={summary.alerts.critical > 0 ? "destructive" : "secondary"}>{summary.alerts.total}</Badge>}</td>
    </>
  );
}

/** Every instance side by side: this one and each peer, with what the peer last reported (kept in memory, so an offline peer shows its last numbers and how old they are). */
export default function FleetPage() {
  const { data, isError, refetch } = usePeers();
  // This instance's own numbers are collected on request, apart from the peers list the sidebar polls.
  const local = useQuery({ queryKey: queryKeys.localSummary, queryFn: () => api.getLocalSummary(), refetchInterval: 15_000, retry: false });
  return (
    <main className="main main-wide">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="page-title m-0!"><Network size={20} />Instances</h1>
        <Button asChild size="sm" variant="outline"><Link to="/settings/peers"><Link2 size={14} />Manage pairing</Link></Button>
      </div>
      {isError && !data ? <div className="form-actions"><span role="alert">Couldn't load the instance list.</span><Button type="button" size="sm" variant="outline" onClick={() => void refetch()}>Retry</Button></div>
        : !data ? <div className="empty" role="status">Loading instances…</div> : (
        <>
          <p className="mb-3 text-xs text-[var(--dim)]">{data.controlling.length === 0
            ? "Only this instance is visible. Pair with another instance to see metrics and projects it shares."
            : "Each row shows what that instance reports. Peer metrics and projects depend on the access it granted."}</p>
          {isError && <p className="mb-3 text-xs text-[var(--dim)]" role="status">Couldn't refresh the instance list. Showing the last response.</p>}
          <div className="card overflow-x-auto">
            <table role="table" className="record-table w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-border text-xs text-[var(--dim)]">
                  <th className="px-3 py-2 font-medium">Instance</th><th className="px-3 py-2 font-medium">State</th><th className="px-3 py-2 font-medium">CPU</th><th className="px-3 py-2 font-medium">Memory</th>
                  <th className="px-3 py-2 font-medium">Disk</th><th className="px-3 py-2 font-medium">Network</th><th className="px-3 py-2 font-medium">Projects</th><th className="px-3 py-2 font-medium">Alerts</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-border">
                  <td className="px-3 py-2.5 font-medium wrap-anywhere"><Link to="/home" className="underline-offset-2 hover:underline">{data.self.name}</Link></td>
                  <td data-label="State" className="px-3 py-2.5"><Badge>Local</Badge></td>
                  <Numbers summary={local.isError ? null : local.data?.summary ?? null} />
                </tr>
                {data.controlling.map((peer) => {
                  const state = PEER_STATE[peer.status.state] ?? PEER_STATE.unknown;
                  return (
                    <tr key={peer.id} className="border-b border-border last:border-b-0">
                      <td className="px-3 py-2.5 wrap-anywhere"><Link to={`/peers/${peer.id}`} className="font-medium underline-offset-2 hover:underline">{peer.name}</Link></td>
                      <td data-label="State" className="px-3 py-2.5">
                        <Badge variant={state.variant}>{state.label}</Badge>
                        {peer.summaryAt && <div className="mt-1 text-xs text-[var(--dim)]">{peer.status.state === "online" ? "Updated" : "Last known"} <TimeAgo ts={peer.summaryAt} /></div>}
                      </td>
                      <Numbers summary={peer.summary} grants={peer.grants} />
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      <MovesPanel />
    </main>
  );
}
