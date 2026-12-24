import { RefreshCw } from "lucide-react";
import { Button } from "../../components/ui/button";
import SubShell from "../../components/SubShell";
import { TRAFFIC_SECTIONS } from "../../lib/navigation";
import { AppSelect } from "../../components/AppSelect";
import { ProjectPicker } from "../../components/ProjectPicker";
import { Field } from "../../components/ui/field";
import { TooltipProvider } from "../../components/ui/tooltip";
import { InsightsProvider, useInsights, useScope, type TrafficScope } from "./InsightsContext";
import { useRequestSample } from "./data";
import { PERIODS, type PeriodId } from "./shared";
import styles from "./Insights.module.scss";

const TRAFFIC_SCOPES = [
  { value: "projects", label: "Workload traffic" },
  { value: "console", label: "Stackport console" },
  { value: "all", label: "Workloads and console" },
];

function FilterBar() {
  const { period, setPeriod, scope, setScope, trafficScope, setTrafficScope, refresh } = useInsights();
  const { options } = useScope();
  return (
    <div className={styles.filterBar}>
      <ProjectPicker items={options} selected={scope} onChange={setScope} triggerClassName={styles.scopeSelect} />
      <Field label="Traffic scope" htmlFor="insights-traffic-scope">
        <AppSelect id="insights-traffic-scope" value={trafficScope} onValueChange={(value) => setTrafficScope(value as TrafficScope)} options={TRAFFIC_SCOPES} triggerClassName={styles.periodSelect} size="sm" />
      </Field>
      <Field label="Period" htmlFor="insights-period">
        <AppSelect id="insights-period" value={period} onValueChange={(v) => setPeriod(v as PeriodId)} options={PERIODS} triggerClassName={styles.periodSelect} size="sm" />
      </Field>
      <Button variant="outline" size="sm" type="button" onClick={refresh} aria-label="Refresh traffic" title="Reload every section">
        <RefreshCw size={13} />
        <span className={styles.hideNarrow}>Refresh</span>
      </Button>
    </div>
  );
}

/** High-severity count from the recent sample, shown on the Anomalies section link. */
function useAnomalyBadge() {
  const { flagged } = useRequestSample();
  const high = flagged.filter((x) => x.flags.some((f) => f.sev === "high")).length;
  return high > 0 ? <span className={styles.sectionBadge}>{high}</span> : null;
}

function TrafficShell() {
  const badge = useAnomalyBadge();
  return <SubShell title="Traffic" basePath="/traffic" sections={TRAFFIC_SECTIONS} badges={{ anomalies: badge }} toolbar={<FilterBar />} />;
}

/** The Traffic pages share one filter bar: projects, what counts as traffic, and the period. */
export default function TrafficLayout() {
  return (
    <InsightsProvider>
      <TooltipProvider>
        <TrafficShell />
      </TooltipProvider>
    </InsightsProvider>
  );
}
