import { SlidersHorizontal } from "lucide-react";
import { AppSelect } from "../../components/AppSelect";
import { ProjectPicker } from "../../components/ProjectPicker";
import SubShell from "../../components/SubShell";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover";
import { Segmented } from "../../components/ui/segmented";
import { Switch } from "../../components/ui/switch";
import { TRAFFIC_SECTIONS } from "../../lib/navigation";
import { useRequestSample } from "./data";
import { PERIODS } from "./shared";
import styles from "./Traffic.module.scss";
import { TrafficProvider, useScope, useTrafficFilters, type TrafficScope } from "./TrafficContext";

const SCOPES = [
  { value: "projects", label: "Projects" },
  { value: "console", label: "This console" },
  { value: "all", label: "Projects and this console" },
];

/** One bar for all three pages: which projects, how far back, and what to leave out. */
function FilterBar() {
  const { period, setPeriod, scope, setScope, trafficScope, setTrafficScope, hideHealthChecks, setHideHealthChecks, maskIps, setMaskIps } = useTrafficFilters();
  const { options } = useScope();
  return (
    <div className={styles.toolbar}>
      <ProjectPicker items={options} selected={scope} onChange={setScope} />
      <Segmented label="Period" value={period} options={PERIODS} onChange={setPeriod} />
      <Popover>
        <PopoverTrigger asChild><Button type="button" variant="outline"><SlidersHorizontal size={14} />Options</Button></PopoverTrigger>
        <PopoverContent align="end" className="w-80">
          <div className={styles.options}>
            <Field label="Count requests to" htmlFor="traffic-scope">
              <AppSelect id="traffic-scope" value={trafficScope} onValueChange={(value) => setTrafficScope(value as TrafficScope)} options={SCOPES} />
            </Field>
            <label><span>Leave out health checks<small>Stackport's own requests to your projects</small></span><Switch checked={hideHealthChecks} onCheckedChange={setHideHealthChecks} /></label>
            <label><span>Hide part of each address<small>For sharing your screen</small></span><Switch checked={maskIps} onCheckedChange={setMaskIps} /></label>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function TrafficShell() {
  const { flagged } = useRequestSample();
  const high = flagged.filter(({ flags }) => flags.some(({ sev }) => sev === "high")).length;
  return <SubShell title="Traffic" basePath="/traffic" sections={TRAFFIC_SECTIONS} toolbar={<div className="mb-4"><FilterBar /></div>}
    badges={{ anomalies: high > 0 ? <span className={styles.badge}>{high}</span> : null }} />;
}

export default function TrafficLayout() {
  return <TrafficProvider><TrafficShell /></TrafficProvider>;
}
