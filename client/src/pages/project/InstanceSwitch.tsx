import { useNavigate, useParams } from "react-router-dom";
import { AppSelect } from "../../components/AppSelect";
import { Tabs, TabsList, TabsTrigger } from "../../components/ui/tabs";
import { useSystemSelector } from "../../context/SystemContext";
import { useLocalTelemetry } from "../../hooks/useLocalTelemetry";
import { projectPath, resolveProjectTab } from "../../lib/projectRoutes";
import { projectStatusLabel } from "../../lib/projectStatus";
import { useProjectPage } from "./ProjectContext";
import styles from "./ProjectPage.module.scss";

const AS_BUTTONS = 4;

/** Which instance the page is about. Only shown for a project that has more than one. */
export function InstanceSwitch() {
  const { instance, siblings } = useProjectPage();
  const { tab } = useParams();
  const navigate = useNavigate();
  const { projects } = useLocalTelemetry();
  const loaded = useSystemSelector((snap) => snap.instances !== null);
  const go = (id: string) => {
    const next = siblings.find((item) => String(item.id) === id);
    if (next) navigate(projectPath(next, resolveProjectTab(tab)?.tab));
  };
  const nameOf = (id: number, name: string) => `${name}, ${projectStatusLabel(projects.get(id)?.displayState ?? "unknown")}`;
  if (!loaded) return null;
  if (siblings.length > AS_BUTTONS) {
    return <AppSelect value={String(instance.id)} onValueChange={go} triggerClassName={styles.instanceSelect} ariaLabel="Instance"
      options={siblings.map((item) => ({ value: String(item.id), label: item.instanceName }))} />;
  }
  return (
    <Tabs value={String(instance.id)} onValueChange={go} className={styles.instances}>
      <TabsList aria-label="Instance">
        {siblings.map((item) => (
          <TabsTrigger key={item.id} value={String(item.id)} title={nameOf(item.id, item.instanceName)}>
            <span className={styles.dot} data-status={projects.get(item.id)?.displayState ?? "unknown"} aria-hidden="true" />{item.instanceName}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
