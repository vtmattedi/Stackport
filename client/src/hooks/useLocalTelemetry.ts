import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../api/client";
import { buildHomeModel, homeFreshness } from "../lib/homeStatus";
import { queryKeys } from "../lib/queryKeys";

export function useLocalTelemetry() {
  const query = useQuery({ queryKey: queryKeys.localStatus, queryFn: ({ signal }) => api.getLocalStatus(signal),
    gcTime: 0, refetchOnMount: "always", refetchInterval: 15_000, staleTime: 10_000, retry: false });
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 5_000);
    return () => window.clearInterval(timer);
  }, []);
  const report = query.isFetchedAfterMount ? query.data : undefined;
  const freshness = report ? homeFreshness(report, query.dataUpdatedAt, Date.now(), query.isError) : { age: null, stale: true, hostStale: true };
  const model = report ? buildHomeModel(report, freshness.stale) : null;
  const projects = new Map(model?.groups.flatMap((group) => group.projects.map((project) => [project.id, project] as const)));
  return { query, report, ...freshness, model, projects };
}
