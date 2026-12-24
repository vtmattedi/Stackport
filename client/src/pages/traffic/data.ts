import { useMemo } from "react";
import { api } from "../../api/client";
import { useTrafficFilters, useTrafficQuery, useScope } from "./TrafficContext";
import { flagsFor, LOG_LIMIT, trafficTotals } from "./traffic";

const TRAFFIC_REFRESH_MS = 60_000;

/** Aggregated nginx numbers for the period, narrowed to the project filter. */
export function useTraffic() {
  const { period, hideHealthChecks, trafficScope } = useTrafficFilters();
  const { hosts, excludeHost } = useScope();
  const hostList = hosts ? [...hosts].sort().join(",") : undefined;
  const workloadOnly = trafficScope === "projects" || undefined;
  const query = useTrafficQuery(
    hostList === "" ? null : `nginx:${period}:${hideHealthChecks}:${excludeHost ?? ""}:${hostList ?? "*"}:${trafficScope}`,
    () => api.getNginxMetrics({ period, excludeHealthChecks: hideHealthChecks || undefined, excludeHost, hosts: hostList, workloadOnly }),
    TRAFFIC_REFRESH_MS,
  );
  const totals = useMemo(() => trafficTotals(query.data), [query.data]);
  return { ...query, totals };
}

/** The most recent LOG_LIMIT requests in scope, with anomaly flags applied. */
export function useRequestSample(requestedHost?: string) {
  const { period, hideHealthChecks, trafficScope, rules } = useTrafficFilters();
  const { hosts, excludeHost } = useScope();
  const hostList = hosts ? [...hosts].sort().join(",") : undefined;
  const workloadOnly = trafficScope === "projects" || undefined;
  const host = requestedHost || (hosts && hosts.size === 1 ? [...hosts][0] : undefined);
  const emptyScope = hosts?.size === 0 || (!!host && (host === excludeHost || (!!hosts && !hosts.has(host))));
  const query = useTrafficQuery(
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
