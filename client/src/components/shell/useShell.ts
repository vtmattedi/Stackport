import { useMemo } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { api, markSignedOut } from "../../api/client";
import { useSocket, useSocketLatency } from "../../context/SocketContext";
import { useSystem } from "../../context/SystemContext";
import { useLocalTelemetry } from "../../hooks/useLocalTelemetry";
import { projectNeedsAttention } from "../../lib/homeStatus";
import { destinationFor } from "../../lib/navigation";
import { projectStatus, type ProjectStatusKind } from "../../lib/projectStatus";
import { queryKeys } from "../../lib/queryKeys";
import { usePeers } from "../../lib/usePeers";

export function useSignOut(): () => void {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { disconnect } = useSocket();
  return () => {
    void api.logout().catch(() => {}).finally(() => {
      markSignedOut();
      queryClient.removeQueries({ queryKey: queryKeys.localStatus, exact: true });
      disconnect();
      navigate("/");
    });
  };
}

export interface PinnedProject { id: number; name: string; status: ProjectStatusKind; plates: number }

/** The favorite projects, and how many projects have a problem right now. */
export function useProjectSummary(): { pinned: PinnedProject[]; attention: number } {
  const { projects } = useSystem();
  const { projects: states } = useLocalTelemetry();
  return useMemo(() => {
    const pinned = (projects ?? []).filter((project) => project.favorite).map((project) => {
      const primary = project.instances.find((instance) => instance.isPrimary) ?? project.instances[0];
      return {
        id: project.id, name: project.name,
        status: projectStatus(project.instances, (id) => states.get(id)?.displayState),
        plates: (primary && states.get(primary.id)?.containers.total) || 1,
      };
    });
    const attention = (projects ?? []).filter((project) => project.instances.some((instance) => {
      const state = states.get(instance.id);
      return state !== undefined && projectNeedsAttention(state);
    })).length;
    return { pinned, attention };
  }, [projects, states]);
}

export interface Connection { label: string; tone: "ok" | "warn" | "down" }

/** The live connection between this browser and Stackport. */
export function useConnection(): Connection {
  const { connected } = useSocket();
  const { ms, unresponsive } = useSocketLatency();
  if (!connected) return { label: "Disconnected", tone: "down" };
  if (unresponsive) return { label: "Not responding", tone: "warn" };
  return { label: ms === null || ms === undefined ? "Connected" : `Connected, ${ms} ms`, tone: "ok" };
}

/** The paired server a page is about, if it is not this one. */
export function useCurrentPeer() {
  const { pathname } = useLocation();
  const peers = usePeers().data?.controlling ?? [];
  const id = /^\/peers\/(\d+)/.exec(pathname)?.[1];
  return id ? peers.find((peer) => String(peer.id) === id) : undefined;
}

export interface Crumb { label: string; to?: string }

/** Where this page is. The last crumb is the page itself and doubles as the title on a phone. */
export function useCrumbs(): Crumb[] {
  const { pathname } = useLocation();
  const { projects, instances } = useSystem();
  const peer = useCurrentPeer();
  const destination = destinationFor(pathname);
  const [, first, id] = pathname.split("/");

  if (first === "peers") {
    const name = peer?.name ?? "Paired server";
    return pathname.split("/").length > 3 ? [{ label: name, to: `/peers/${id}` }, { label: id && pathname.endsWith("/new") ? "New project" : "Project" }] : [{ label: name }];
  }
  if (first === "oauth") return [{ label: "Connect an app" }];
  if (!destination) return [];
  if (first === "projects" && id) {
    return [{ label: "Projects", to: "/projects" }, { label: projects?.find((project) => String(project.id) === id)?.name ?? "Project" }];
  }
  if (first === "instances") {
    const instance = instances?.find((item) => String(item.id) === id);
    return [{ label: "Projects", to: "/projects" }, ...(instance ? [{ label: instance.name }] : [{ label: "Instance" }])];
  }
  // Domains, Traffic and Server show their sections as tabs right below, so naming one here would repeat it.
  const section = first === "settings" ? destination.sections?.find(({ path }) => pathname.startsWith(`/settings/${path}`)) : undefined;
  return section ? [{ label: destination.label, to: destination.path }, { label: section.label }] : [{ label: destination.label }];
}
