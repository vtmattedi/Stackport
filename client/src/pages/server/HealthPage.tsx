import { HostHealth } from "./HostHealth";
import { ProjectUsage } from "./ProjectUsage";

/** Server > Health: how the machine is doing, then which projects are using it. */
export default function HealthPage() {
  return <><HostHealth /><ProjectUsage /></>;
}
