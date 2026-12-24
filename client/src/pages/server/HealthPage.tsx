import { AppSelect } from "../../components/AppSelect";
import { ProjectPicker } from "../../components/ProjectPicker";
import { SubShellSectionHeader } from "../../components/SubShell";
import { Field } from "../../components/ui/field";
import { TooltipProvider } from "../../components/ui/tooltip";
import { InsightsProvider, useInsights, useScope } from "../insights/InsightsContext";
import ResourcesSection from "../insights/ResourcesSection";
import { PERIODS, type PeriodId } from "../insights/shared";
import insights from "../insights/Insights.module.scss";
import { HardwareSection } from "./HardwareSection";

/** Server > Health: how the machine is doing, then which projects are using it. */
export default function HealthPage() {
  return (
    <>
      <HardwareSection />
      <InsightsProvider>
        <TooltipProvider><ProjectUsage /></TooltipProvider>
      </InsightsProvider>
    </>
  );
}

function ProjectUsage() {
  const { period, setPeriod, scope, setScope } = useInsights();
  const { options } = useScope();
  return (
    <section id="usage" className="grid min-w-0 gap-4" aria-label="Usage by project">
      <SubShellSectionHeader title="Who is using it" actions={
        <div className={insights.filterBar}>
          <ProjectPicker items={options} selected={scope} onChange={setScope} triggerClassName={insights.scopeSelect} />
          <Field label="Period" htmlFor="usage-period">
            <AppSelect id="usage-period" value={period} onValueChange={(value) => setPeriod(value as PeriodId)} options={PERIODS} triggerClassName={insights.periodSelect} size="sm" />
          </Field>
        </div>} />
      <ResourcesSection />
    </section>
  );
}
