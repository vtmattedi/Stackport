import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { api, isAuthenticated } from "../api/client";
import type { LocalStatusReport } from "../api/types";
import { useSocket } from "../context/SocketContext";
import { buildHomeModel, homeFreshness } from "../lib/homeStatus";
import { queryKeys } from "../lib/queryKeys";
import { KEPT_MS, readStatus, saveStatus } from "../lib/statusCache";

/** Keeps the shared status current: the server sends it whenever something changes. Mounted once, by the shell. */
export function useStatusFeed(): void {
  const queryClient = useQueryClient();
  const { subscribe, unsubscribe } = useSocket();
  useEffect(() => {
    const receive = (report: LocalStatusReport | null) => {
      if (report) queryClient.setQueryData(queryKeys.localStatus, report);
    };
    subscribe("home", receive);
    return () => unsubscribe("home", receive);
  }, [subscribe, unsubscribe, queryClient]);
  const { data, dataUpdatedAt } = useStatusQuery();
  useEffect(() => {
    if (data && isAuthenticated()) saveStatus(data, dataUpdatedAt);
  }, [data, dataUpdatedAt]);
}

/** One copy for every page. It starts from what this browser last saw; the request covers the time until the first push, and a lost connection. */
function useStatusQuery() {
  return useQuery({
    queryKey: queryKeys.localStatus, queryFn: ({ signal }) => api.getLocalStatus(signal),
    initialData: () => readStatus()?.report, initialDataUpdatedAt: () => readStatus()?.at,
    refetchInterval: 15_000, staleTime: 10_000, retry: false,
  });
}

/** The state of this server's projects, and how much to trust it. */
export function useLocalTelemetry() {
  const query = useStatusQuery();
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 5_000);
    return () => window.clearInterval(timer);
  }, []);
  const report = query.data;
  const freshness = report ? homeFreshness(report, query.dataUpdatedAt, Date.now(), query.isError) : { age: null, stale: true, hostStale: true };
  // Old, but the answer is on its way: say how old it is, and do not call it a problem yet.
  const checking = freshness.stale && !query.isError && query.fetchStatus === "fetching";
  const recent = freshness.age !== null && freshness.age * 1000 <= KEPT_MS;
  const model = useMemo(() => report ? buildHomeModel(report, freshness.stale, recent) : null, [report, freshness.stale, recent]);
  const projects = useMemo(() => new Map(model?.projects.map((project) => [project.id, project] as const)), [model]);
  return { query, report, ...freshness, checking, model, projects };
}
