import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { FolderDot, Loader, Plus, RefreshCw, Server } from "lucide-react";
import { api } from "../../api/client";
import { PeerBanner } from "../../components/PeerBanner";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { queryKeys } from "../../lib/queryKeys";
import { usePeer } from "./PeerLayout";
import { PeerStatusPanel } from "./PeerStatusPanel";
import { PeerProjectsInventory } from "./PeerProjectsInventory";

export default function PeerProjects() {
  const peer = usePeer();
  const connectedIdentity = peer.status.state !== "revoked" && peer.status.state !== "identity-mismatch";
  const canReadProjects = connectedIdentity && peer.grants.includes("projects:read");
  const canCreateProject = canReadProjects && peer.grants.includes("projects:write");
  const query = useQuery({ queryKey: queryKeys.peerProjects(peer.id), queryFn: () => api.getPeerProjects(peer.id), enabled: canReadProjects, refetchInterval: 30_000, retry: false });
  const projects = query.data?.data.projects ?? null;
  const stale = !!query.data?.stale || peer.status.state === "offline";

  return (
    <main className="main">
      <PeerBanner peer={peer} stale={canReadProjects && !query.error && !!projects && stale} fetchedAt={query.data?.fetchedAt} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="page-title wrap-anywhere">{canReadProjects ? <FolderDot size={20} /> : <Server size={20} />}{peer.name}{canReadProjects ? " projects" : ""}</h1>
        {canCreateProject && <Button asChild size="sm" className="ml-auto"><Link to={`/peers/${peer.id}/new`}><Plus size={13} />New project</Link></Button>}
        {canReadProjects && <Button type="button" variant="outline" size="sm" className={canCreateProject ? undefined : "ml-auto"} disabled={query.isFetching} onClick={() => void query.refetch()}>
          {query.isFetching ? <Loader size={13} className="spin" /> : <RefreshCw size={13} />}Refresh
        </Button>}
      </div>

      {connectedIdentity && <PeerStatusPanel peer={peer} />}

      {!connectedIdentity && <div className="empty">Project inventory is unavailable for this connection.</div>}
      {connectedIdentity && !canReadProjects && <div className="empty">This connection has limited access. Project inventory requires the View grant.</div>}

      {canReadProjects && query.error && (
        <Alert variant="destructive" className="mb-4"><AlertDescription>
          {query.error instanceof Error ? query.error.message : "Couldn't read the peer's projects."}
        </AlertDescription></Alert>
      )}

      {canReadProjects && query.isLoading && <div className="empty" role="status">Loading projects…</div>}
      {canReadProjects && !query.error && projects && <PeerProjectsInventory key={peer.instanceId} peer={peer} projects={projects}
        stale={stale} fetchedAt={query.data?.fetchedAt} />}
    </main>
  );
}
