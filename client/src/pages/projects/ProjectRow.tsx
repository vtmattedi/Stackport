import { Link, useNavigate } from "react-router-dom";
import { Ellipsis, Logs, Pin, PinOff, Rocket, RotateCw, Settings2 } from "lucide-react";
import type { Instance } from "../../api/types";
import type { DeployRequest } from "../../components/deploy/DeployPanel";
import { ProjectGlyph } from "../../components/ProjectGlyph";
import { Sparkline } from "../../components/Sparkline";
import { TimeAgo } from "../../components/TimeAgo";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Menu, MenuItem, MenuSeparator } from "../../components/ui/menu";
import type { ProjectSummary } from "../../lib/overview";
import type { ProjectInventoryItem } from "../../lib/projectInventory";
import { projectStatusLabel } from "../../lib/projectStatus";
import { projectPath } from "../../lib/projectRoutes";
import styles from "./ProjectList.module.scss";

interface Props {
  project: ProjectInventoryItem;
  summary: ProjectSummary | undefined;
  /** CPU over the last day. */
  usage: readonly (number | null)[] | undefined;
  selection?: { checked: boolean; onChange: (checked: boolean) => void };
  onPin: () => void;
  onOpen: (request: DeployRequest) => void;
  onResume: (instance: Instance) => void;
}

/** One project on one line. The whole line opens it. */
export function ProjectRow({ project, summary, usage, selection, onPin, onOpen, onResume }: Props) {
  const navigate = useNavigate();
  const primary = project.primary;
  const status = summary?.status ?? "unknown";
  const tone = summary?.needs && status === "ready" ? "problem" : status;
  const site = primary?.domains?.[0] ?? project.domains[0];
  const unfinished = !!primary && (project.importPending || (status === "not-deployed" && project.domains.length === 0));
  const canDeploy = !!primary && !primary.paused && (project.sourceType === "upload" || !!primary.desiredBranch);
  const others = project.instances.length - 1;
  return (
    <li className={styles.row} data-selected={selection?.checked || undefined}>
      {selection
        ? <label className={styles.check}><Checkbox aria-label={`Select ${project.name}`} checked={selection.checked} onCheckedChange={(value) => selection.onChange(value === true)} /></label>
        : <ProjectGlyph status={tone} plates={summary?.plates} size={30} />}
      <span className={styles.name}>
        <Link to={`/projects/${project.id}`}>{project.name}</Link>
        {project.favorite && <Pin size={12} aria-label="Pinned" />}
        <small>{others > 0 ? `${primary?.instanceName ?? ""} +${others}` : primary?.desiredBranch ?? (project.sourceType === "upload" ? "files" : "")}</small>
      </span>
      <span className={styles.status} data-status={tone} title={summary?.label}><span>{projectStatusLabel(status)}{summary?.note ? <i>, {summary.note}</i> : summary?.unchecked && <i className={styles.unchecked}>, not checked</i>}</span></span>
      <span className={styles.site}>{site && <a href={`${site.useSsl ? "https" : "http"}://${site.domain}`} target="_blank" rel="noreferrer" className="mono">{site.domain}</a>}{project.domains.length > 1 && <small> +{project.domains.length - 1}</small>}</span>
      <span className={styles.commit} title={summary?.reason ?? primary?.lastCommitMessage ?? undefined}>
        {summary?.reason && <em data-status={status}>{summary.reason} </em>}
        {summary?.note && <em data-note>{summary.note[0]!.toUpperCase() + summary.note.slice(1)}. </em>}
        {primary?.lastCommitMessage ?? (project.sourceType === "upload" ? "Uploaded files" : status === "not-deployed" ? "Never deployed" : primary?.lastCommitSha?.slice(0, 7) ?? "Commit not recorded")}
        {primary?.lastCommitAt && <>, <TimeAgo ts={primary.lastCommitAt} /></>}
      </span>
      <span className={styles.usage} title="CPU, last 24 hours">{usage && <Sparkline values={usage} color="#7d80ff" />}</span>
      <span className={styles.actions}>
        {unfinished ? <Button type="button" variant="outline" size="sm" onClick={() => onResume(primary)}><Settings2 />Finish setup</Button>
          : canDeploy && <Button type="button" variant="outline" size="sm" className={styles.hover} onClick={() => onOpen({ mode: "deploy", instance: primary })}>Deploy</Button>}
        <Menu label={`Actions for ${project.name}`} trigger={<Button type="button" variant="ghost" size="icon-sm" aria-label={`Actions for ${project.name}`}><Ellipsis /></Button>}>
          {canDeploy && <MenuItem onSelect={() => onOpen({ mode: "deploy", instance: primary })}><Rocket />Deploy</MenuItem>}
          {primary && !primary.paused && status !== "not-deployed" && <MenuItem onSelect={() => onOpen({ mode: "restart", instance: primary })}><RotateCw />Restart</MenuItem>}
          {primary && <MenuItem onSelect={() => navigate(projectPath(primary, "logs"))}><Logs />Open logs</MenuItem>}
          {primary && <MenuItem onSelect={() => navigate(projectPath(primary, "settings"))}><Settings2 />Settings</MenuItem>}
          <MenuSeparator />
          <MenuItem onSelect={onPin}>{project.favorite ? <><PinOff />Unpin from the sidebar</> : <><Pin />Pin to the sidebar</>}</MenuItem>
        </Menu>
      </span>
    </li>
  );
}
