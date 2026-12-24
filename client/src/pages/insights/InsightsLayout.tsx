import { BarChart2, LayoutDashboard, Cpu, Radar, ScrollText, ShieldAlert, RefreshCw } from "lucide-react";
import { Button } from "../../components/ui/button";
import { useLocation } from "react-router-dom";
import SubShell from "../../components/SubShell";
import { AppSelect } from "../../components/AppSelect";
import { ProjectPicker } from "../../components/ProjectPicker";
import { Field } from "../../components/ui/field";
import { TooltipProvider } from "../../components/ui/tooltip";
import { InsightsProvider, useInsights, useScope, type TrafficScope } from "./InsightsContext";
import { useRequestSample } from "./data";
import { PERIODS, type PeriodId } from "./shared";
import styles from "./Insights.module.scss";

export const INSIGHTS_SECTIONS = [
  { path: "overview", label: "Overview", icon: LayoutDashboard },
  { path: "resources", label: "Resources", icon: Cpu },
  { path: "traffic", label: "Traffic", icon: Radar },
  { path: "requests", label: "Requests", icon: ScrollText },
  { path: "anomalies", label: "Anomalies", icon: ShieldAlert },
] as const;

const TRAFFIC_SCOPES = [
  { value: "projects", label: "Workload traffic" },
  { value: "console", label: "Stackport console" },
  { value: "all", label: "Workloads and console" },
];

function FilterBar() {
  const { period, setPeriod, scope, setScope, trafficScope, setTrafficScope, refresh } = useInsights();
  const resources = useLocation().pathname.endsWith("/resources");
  const { options } = useScope();
  return (
    <div className={styles.filterBar}>
      <ProjectPicker items={options} selected={scope} onChange={setScope} triggerClassName={styles.scopeSelect} />
      {!resources && <Field label="Traffic scope" htmlFor="insights-traffic-scope">
        <AppSelect id="insights-traffic-scope" value={trafficScope} onValueChange={(value) => setTrafficScope(value as TrafficScope)} options={TRAFFIC_SCOPES} triggerClassName={styles.periodSelect} size="sm" />
      </Field>}
      <Field label="Period" htmlFor="insights-period">
        <AppSelect id="insights-period" value={period} onValueChange={(v) => setPeriod(v as PeriodId)} options={PERIODS} triggerClassName={styles.periodSelect} size="sm" />
      </Field>
      <Button variant="outline" size="sm" type="button" onClick={refresh} aria-label="Refresh Insights" title="Reload every section">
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

function InsightsShell() {
  const badge = useAnomalyBadge();
  const sections = INSIGHTS_SECTIONS.map((s) => (s.path === "anomalies" ? { ...s, badge } : s));
  return (
    <SubShell title="Insights" icon={BarChart2} basePath="/insights" sections={sections} actions={<FilterBar />}/>
  );
}

/** Insights shell: one filter bar (projects + period) shared by every section beside the section list. */
export default function InsightsLayout() {
  return (
    <InsightsProvider>
      <TooltipProvider>
        <InsightsShell />
      </TooltipProvider>
    </InsightsProvider>
  );
}
