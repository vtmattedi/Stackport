import { lazy, Suspense, useState } from "react";
import { Eraser, Ellipsis, Loader, RotateCw, ScrollText, SquareTerminal } from "lucide-react";
import { Link } from "react-router-dom";
import type { ContainerInfo } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { ProjectGlyph } from "../../components/ProjectGlyph";
import { ServiceError } from "../../components/ServiceError";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem } from "../../components/ui/menu";
import { useSystemActions } from "../../context/SystemContext";
import { useProjectPage } from "./ProjectContext";
import styles from "./ProjectPage.module.scss";

// The terminal is about 90 KB; it loads when one is opened.
const ContainerShellDialog = lazy(() => import("../../components/ContainerShellDialog").then((module) => ({ default: module.ContainerShellDialog })));

/** What runs for this project, with the things one does to a single container. */
export function ContainersCard() {
  const { instance, docker, running, path } = useProjectPage();
  const { redeployProjectContainer, dropProjectServiceVolumes } = useSystemActions();
  const confirm = useConfirm();
  const [shell, setShell] = useState<ContainerInfo | null>(null);
  const containers = docker?.stack?.containers ?? [];
  const busyWith = typeof running?.meta?.["service"] === "string" ? running.meta["service"] : null;
  const logsPath = (service: string) => { const to = path("logs"); return `${to}${to.includes("?") ? "&" : "?"}service=${encodeURIComponent(service)}`; };

  async function deleteData(service: string) {
    if (!(await confirm({
      title: `Delete the data of ${service}?`,
      description: `Stops ${service} and permanently deletes every volume mounted into it, such as a database's contents. This cannot be undone.`,
      confirmLabel: "Delete its data", destructive: true, requireText: service,
    }))) return;
    await dropProjectServiceVolumes(instance.id, service);
  }

  return (
    <section className={styles.listCard} aria-labelledby="containers-heading">
      <header><h2 id="containers-heading">Containers</h2></header>
      {!docker ? <p className={styles.empty}><Loader size={15} className="spin" aria-label="Loading" /></p>
        : !docker.available ? <div className={styles.empty}><ServiceError service="Docker" reason={docker.reason} /></div>
        : containers.length === 0 ? <p className={styles.empty}>Nothing runs for this project yet.</p>
        : <ul>
          {containers.map((item) => {
            const name = item.service ?? item.name;
            const up = item.state === "running";
            return (
              <li key={item.id} className={styles.container}>
                <ProjectGlyph status={up ? "ready" : item.healthCheckIgnored ? "unknown" : "down"} size={26} />
                <span className={styles.containerName}>
                  <span className="mono">{name}</span>
                  <small>{item.status || item.state}{item.healthCheckIgnored ? ", helper" : ""}</small>
                </span>
                <span className={styles.containerActions}>
                  <Button asChild variant="ghost" size="icon"><Link to={logsPath(name)} aria-label={`Logs of ${name}`} title="Logs"><ScrollText size={16} /></Link></Button>
                  <Button type="button" variant="ghost" size="icon" onClick={() => setShell(item)} disabled={!up} aria-label={`Open a shell in ${name}`} title={up ? "Shell" : "It has to run to open a shell"}><SquareTerminal size={16} /></Button>
                  {containers.length > 1 && <Menu label={`More for ${name}`} trigger={
                    <Button type="button" variant="ghost" size="icon" aria-label={`More for ${name}`}>{busyWith === name ? <Loader size={16} className="spin" /> : <Ellipsis size={16} />}</Button>}>
                    <MenuItem disabled={!!running || instance.paused} onSelect={() => void redeployProjectContainer(instance.id, name)}><RotateCw />Rebuild and restart only {name}</MenuItem>
                    <MenuItem danger disabled={!!running} onSelect={() => void deleteData(name)}><Eraser />Delete its data</MenuItem>
                  </Menu>}
                </span>
              </li>
            );
          })}
        </ul>}
      {shell && <Suspense fallback={null}><ContainerShellDialog container={shell} onClose={() => setShell(null)} /></Suspense>}
    </section>
  );
}
