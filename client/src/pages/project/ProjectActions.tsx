import { useState } from "react";
import { Activity, CopyPlus, Ellipsis, ExternalLink, History, Pause, Pin, PinOff, Play, Rocket, RotateCw, Square } from "lucide-react";
import { api } from "../../api/client";
import { useConfirm } from "../../components/ConfirmDialog";
import { useDeployPanel } from "../../components/deploy/DeployPanel";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuSeparator } from "../../components/ui/menu";
import { useSystemActions } from "../../context/SystemContext";
import { notify } from "../../lib/notify";
import { AddInstancePanel } from "./AddInstancePanel";
import { useProjectPage } from "./ProjectContext";
import styles from "./ProjectPage.module.scss";

/** Restart and Deploy, with the rest of what can be done to a project in a menu. */
export function ProjectActions() {
  const { project, instance, setInstance, siblings, domains, docker, running } = useProjectPage();
  const openPanel = useDeployPanel();
  const confirm = useConfirm();
  const { startProjectAction, refreshSystem, refreshProjects } = useSystemActions();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const blocked = !!running || busy;
  const deployed = !!docker?.stack;
  const site = domains[0];
  const canAdd = project.sourceType === "github" && !!project.githubRepo;

  async function act(work: () => Promise<unknown>, failure: string) {
    setBusy(true);
    try { await work(); } catch (error) { notify.error(error, failure); } finally { setBusy(false); }
  }

  async function togglePaused() {
    if (!instance.paused && !(await confirm({
      title: `Pause ${instance.name}?`,
      description: "Its hostnames stop answering, and automatic deploys and health checks stop. The containers keep running.",
      confirmLabel: "Pause",
    }))) return;
    await act(async () => {
      setInstance(instance.paused ? await api.resumeProject(instance.id) : await api.pauseProject(instance.id));
      notify.success(`${instance.name} is ${instance.paused ? "running again" : "paused"}.`);
      refreshSystem();
      refreshProjects();
    }, instance.paused ? "Could not resume it" : "Could not pause it");
  }

  async function stop() {
    if (!(await confirm({
      title: `Stop ${instance.name}?`,
      description: "Stops and removes its containers, so the site goes down. Its data stays, and Deploy starts it again.",
      confirmLabel: "Stop", destructive: true,
    }))) return;
    await startProjectAction(instance.id, "stop");
  }

  return (
    <div className={styles.actions}>
      {instance.paused
        ? <Button type="button" onClick={() => void togglePaused()} disabled={blocked}><Play size={14} />Resume</Button>
        : <>
          {deployed && <Button type="button" variant="outline" onClick={() => openPanel({ mode: "restart", instance })} disabled={blocked}><RotateCw size={14} />Restart</Button>}
          <Button type="button" onClick={() => openPanel({ mode: "deploy", instance })} disabled={blocked}><Rocket size={14} />Deploy</Button>
        </>}
      <Menu label="More actions" trigger={<Button type="button" variant="outline" size="icon" aria-label="More actions"><Ellipsis size={16} /></Button>}>
        {site && <MenuItem onSelect={() => window.open(`${site.useSsl ? "https" : "http"}://${site.domain}`, "_blank", "noopener")}><ExternalLink />Open the site</MenuItem>}
        <MenuItem onSelect={() => openPanel({ mode: "rollback", instance })} disabled={blocked || instance.paused || !deployed}><History />Go back to the previous version</MenuItem>
        {instance.healthCheckIntervalS > 0 && <MenuItem disabled={blocked || instance.paused}
          onSelect={() => void act(async () => { setInstance(await api.checkProject(instance.id)); notify.success("Health checked."); }, "The health check could not run")}><Activity />Check health now</MenuItem>}
        <MenuItem onSelect={() => void act(async () => {
          if (project.favorite) await api.unfavoriteProject(project.id); else await api.favoriteProject(project.id);
          refreshProjects();
        }, "Could not change the pinned projects")}>{project.favorite ? <><PinOff />Unpin from the sidebar</> : <><Pin />Pin to the sidebar</>}</MenuItem>
        {canAdd && <MenuItem onSelect={() => setAdding(true)}><CopyPlus />Add {siblings.length > 1 ? "another" : "a second"} instance</MenuItem>}
        <MenuSeparator />
        {!instance.paused && <MenuItem onSelect={() => void togglePaused()} disabled={blocked}><Pause />Pause</MenuItem>}
        <MenuItem danger onSelect={() => void stop()} disabled={blocked || !deployed}><Square />Stop</MenuItem>
      </Menu>
      <AddInstancePanel project={project} open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}
