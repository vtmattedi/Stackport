import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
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
  const model = useMemo(() => report ? buildHomeModel(report, freshness.stale) : null, [report, freshness.stale]);
  const projects = useMemo(() => new Map(model?.projects.map((project) => [project.id, project] as const)), [model]);
  return { query, report, ...freshness, model, projects };
}
