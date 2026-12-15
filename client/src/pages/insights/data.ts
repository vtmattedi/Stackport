import { useMemo } from "react";
import { api } from "../../api/client";
import type { MetricsData, ResourceMetric } from "../../api/types";
import { useInsights, useInsightsQuery, useScope } from "./InsightsContext";
import { RESOURCE_RETENTION_HOURS } from "./shared";
import { flagsFor, LOG_LIMIT, trafficTotals } from "./traffic";

export function useResourceHours() {
  const { hours } = useInsights();
  return Math.min(hours, RESOURCE_RETENTION_HOURS);
}

const NO_DEPLOY_METRICS: MetricsData = {
  deploys: { total: 0, success: 0, failed: 0, byDay: [], recentFailures: [] },
  healthChecks: { projects: [] },
  notifications: { total: 0, success: 0, failed: 0 },
};

export function useDeployMetrics() {
  const { hours } = useInsights();
  const { isScoped, projectIds } = useScope();
  // Scoped to StackPort alone: it has no deploys or health checks of its own.
  const none = isScoped && projectIds.length === 0;
  const query = useInsightsQuery(
    none ? null : `metrics:${hours}:${projectIds.join(",")}`,
    () => api.getMetrics(undefined, projectIds, hours),
  );
  return none ? { data: NO_DEPLOY_METRICS, loading: false, error: false } : query;
}

export function useHardware() {
  const hours = useResourceHours();
  return useInsightsQuery(`hardware:${hours}`, () => api.getHardware(hours));
}

export function useResourceSummary() {
  const hours = useResourceHours();
  return useInsightsQuery(`resources:${hours}`, () => api.getProjectResourcesSummary(hours));
}

export function useResourceTimeseries(metric: ResourceMetric) {
  const hours = useResourceHours();
  const { isScoped, projectIds } = useScope();
  const ids = projectIds.join(",");
  return useInsightsQuery(
    isScoped && !ids ? null : `resources-ts:${hours}:${metric}:${ids}`,
    () => api.getProjectResourcesTimeseries({ hours, metric, projectIds }),
  );
}

export function useProjectResources(projectId: number | null) {
  const hours = useResourceHours();
  return useInsightsQuery(
    projectId == null ? null : `project-resources:${projectId}:${hours}`,
    () => api.getProjectResources(projectId!, hours),
  );
}

const TRAFFIC_REFRESH_MS = 60_000;

/** Aggregated nginx numbers for the period, narrowed to the project filter. */
export function useTraffic() {
  const { period, hideHealthChecks, trafficScope } = useInsights();
  const { hosts, excludeHost } = useScope();
  const hostList = hosts ? [...hosts].sort().join(",") : undefined;
  const workloadOnly = trafficScope === "projects" || undefined;
  const query = useInsightsQuery(
    hostList === "" ? null : `nginx:${period}:${hideHealthChecks}:${excludeHost ?? ""}:${hostList ?? "*"}:${trafficScope}`,
    () => api.getNginxMetrics({ period, excludeHealthChecks: hideHealthChecks || undefined, excludeHost, hosts: hostList, workloadOnly }),
    TRAFFIC_REFRESH_MS,
  );
  const totals = useMemo(() => trafficTotals(query.data), [query.data]);
  return { ...query, totals };
}

/** The most recent LOG_LIMIT requests in scope, with anomaly flags applied. */
export function useRequestSample(requestedHost?: string) {
  const { period, hideHealthChecks, trafficScope, rules } = useInsights();
  const { hosts, excludeHost } = useScope();
  const hostList = hosts ? [...hosts].sort().join(",") : undefined;
  const workloadOnly = trafficScope === "projects" || undefined;
  const host = requestedHost || (hosts && hosts.size === 1 ? [...hosts][0] : undefined);
  const emptyScope = hosts?.size === 0 || (!!host && (host === excludeHost || (!!hosts && !hosts.has(host))));
  const query = useInsightsQuery(
    emptyScope ? null : `nginx-requests:${period}:${hideHealthChecks}:${host ?? "*"}:${excludeHost ?? ""}:${hostList ?? "*"}:${trafficScope}`,
    () => api.getNginxLogEntries({ period, excludeHealthChecks: hideHealthChecks || undefined, excludeHost, host, hosts: hostList, workloadOnly, limit: LOG_LIMIT }),
    TRAFFIC_REFRESH_MS,
  );
  const entries = useMemo(() => {
    const all = query.data?.entries ?? [];
    if (emptyScope) return [];
    return all.filter((entry) => {
      const name = entry.host?.toLowerCase();
      return (!excludeHost || name !== excludeHost) && (!host || name === host) && (!hosts || (!!name && hosts.has(name)));
    });
  }, [query.data, hosts, host, excludeHost, emptyScope]);
  const flagged = useMemo(
    () => entries.map((entry) => ({ entry, flags: flagsFor(entry, rules) })).filter((x) => x.flags.length > 0),
    [entries, rules],
  );
  return { ...query, entries, flagged };
}
