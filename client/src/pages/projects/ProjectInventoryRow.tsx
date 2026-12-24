import { Link } from "react-router-dom";
import { GitBranch, Loader, RefreshCw, Settings2, Star, Upload } from "lucide-react";
import type { Credential, Instance } from "../../api/types";
import type { ProjectInventoryItem } from "../../lib/projectInventory";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip";
import { TimeAgo } from "../../components/TimeAgo";
import { ProjectOrganizationMeta } from "../../components/ProjectOrganizationMeta";
import type { HomeProject } from "../../lib/homeStatus";
import type { GroupBy } from "../../lib/projectOrganization";
import { projectStatus, explainProjectStatus, projectStatusLabel, type ProjectStatusKind } from "../../lib/projectStatus";
import { cn } from "../../lib/utils";
import styles from "../Projects.module.scss";

const STATUS_PILL_CLASS: Record<ProjectStatusKind, string> = {
  ready: styles.statusReady,
  down: styles.statusDown,
  problem: styles.statusWarn,
  "not-deployed": styles.statusIdle,
  paused: styles.statusWarn,
  unknown: styles.statusIdle,
};

function StatusPill({ status, reason }: { status: ProjectStatusKind; reason: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn(styles.statusPill, STATUS_PILL_CLASS[status])} tabIndex={0}>
          <span className={styles.statusPillDot} />
          {projectStatusLabel(status)}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{reason}</TooltipContent>
    </Tooltip>
  );
}

function githubTokenLabel(project: Pick<ProjectInventoryItem, "githubCredentialId">, githubCredentials: Credential[]): string {
  if (project.githubCredentialId) {
    const credential = githubCredentials.find((item) => item.id === project.githubCredentialId);
    return credential ? `GitHub token: ${credential.alias}` : `GitHub token: #${project.githubCredentialId}`;
  }
  const defaultCredential = githubCredentials.find((item) => item.isDefault);
  return defaultCredential ? `GitHub token: ${defaultCredential.alias} (default)` : "No GitHub token selected";
}

export function ProjectInventoryRow({ project: item, observed, groupBy, githubCredentials, favoriteBusy, deployBusy, onFavorite, onDeploy, onResume, selection }: {
  project: ProjectInventoryItem;
  /** Observed state of each instance, by instance ID. */
  observed: ReadonlyMap<number, HomeProject>;
  groupBy: GroupBy;
  githubCredentials: Credential[];
  favoriteBusy: boolean;
  deployBusy: boolean;
  onFavorite: (project: ProjectInventoryItem) => void;
  onDeploy: (instance: Instance) => void;
  onResume: (instance: Instance) => void;
  selection?: { checked: boolean; onChange: (value: boolean) => void };
}) {
  const p = item.primary;
  const pStatus = projectStatus(item.instances, (id) => observed.get(id)?.displayState);
  const primaryObserved = p ? observed.get(p.id) : undefined;
  const pStatusReason = item.instances.length > 1
    ? `${item.instances.length} instances. ${item.instances.map((instance) => `${instance.instanceName}: ${projectStatusLabel(observed.get(instance.id)?.displayState ?? "unknown")}`).join(" · ")}`
    : explainProjectStatus(primaryObserved);
  const tokenLabel = githubTokenLabel(item, githubCredentials);
  const isGithub = item.sourceType !== "upload" && !!item.githubRepo;
  const canDeploy = !!p && (isGithub || item.sourceType === "upload");
  return (
    <tr className={cn(styles.projectRow, selection?.checked && styles.selectedRow)}>
      <td data-label="Project">
        <div className={styles.nameCell}>
          {selection && <label className={styles.selectProject}>
            <Checkbox aria-label={`Select ${item.name}`} checked={selection.checked} onCheckedChange={(value) => selection.onChange(value === true)} />
          </label>}
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="touch-icon"
            aria-label={item.favorite ? `Unfavorite ${item.name}` : `Favorite ${item.name}`}
            aria-pressed={item.favorite}
            disabled={favoriteBusy}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); onFavorite(item); }}
          >
            <Star
              size={14}
              fill={item.favorite ? "currentColor" : "none"}
              style={item.favorite ? { color: "var(--brand)" } : undefined}
            />
          </Button>
          <div className={styles.nameStack}>
            <Link className={cn("ext-link", styles.projectName)} to={`/projects/${item.id}`}>{item.name}</Link>
            <span className={styles.subLine}>
              {item.githubRepo ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className={styles.repo} tabIndex={0} aria-label={`${item.githubRepo}, ${tokenLabel}`}>
                      <GitBranch size={11} />
                      <span className="mono">{item.githubRepo}</span>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top">{tokenLabel}</TooltipContent>
                </Tooltip>
              ) : item.sourceType === "upload" ? (
                <span className={styles.repo}><Upload size={11} />Uploaded files</span>
              ) : <span>No source set</span>}
              <span>{item.instances.length} {item.instances.length === 1 ? "instance" : "instances"}</span>
            </span>
            <ProjectOrganizationMeta group={item.groupName} classification={item.classification} groupBy={groupBy} />
            {item.secondary.length > 0 && <span className={styles.subLine}>
              {item.secondary.map((instance) => {
                const status = observed.get(instance.id)?.displayState ?? (instance.paused ? "paused" : "unknown");
                return (
                  <Link key={instance.id} className="ext-link" to={`/instances/${instance.id}`} title={`${projectStatusLabel(status)}${instance.desiredBranch ? ` · ${instance.desiredBranch}` : ""}`}>
                    {instance.instanceName}{status === "ready" ? "" : ` (${projectStatusLabel(status).toLowerCase()})`}
                  </Link>
                );
              })}
            </span>}
          </div>
        </div>
      </td>
      <td data-label="Status">
        <StatusPill status={pStatus} reason={pStatusReason} />
      </td>
      <td data-label="Deployed">
        {p?.lastCommitSha ? (
          <div className={styles.commitCell}>
            <span>
              <span className="mono">{p.lastCommitSha.slice(0, 7)}</span>
              {p.lastCommitMessage && <span className={styles.commitMessage} title={p.lastCommitMessage}> {p.lastCommitMessage}</span>}
            </span>
            {p.lastCommitAt && <span className={styles.subLine}><TimeAgo ts={p.lastCommitAt} />{p.lastCommitAuthor ? ` · ${p.lastCommitAuthor}` : ""}</span>}
          </div>
        ) : <span className="muted-text">{item.sourceType === "upload" ? "Uploaded" : "Not deployed yet"}</span>}
      </td>
      <td data-label="Domain">
        {item.domains.length > 0 ? (
          <span className="url-row">
            <a
              className="ext-link mono"
              href={`${(p?.domains?.[0] ?? item.domains[0]).useSsl ? "https" : "http"}://${(p?.domains?.[0] ?? item.domains[0]).domain}`}
              target="_blank"
              rel="noreferrer"
            >
              {(p?.domains?.[0] ?? item.domains[0]).domain}
            </a>
            {item.domains.length > 1 && (
              <span className="muted-text" style={{ fontSize: "0.85em" }}>+{item.domains.length - 1} more</span>
            )}
          </span>
        ) : <span className="muted-text">No domain</span>}
      </td>
      <td className={styles.actionsCell}>
        {p && (item.importPending || (primaryObserved?.displayState === "not-deployed" && item.domains.length === 0)) && (
          <Button type="button" variant="outline" size="xs" onClick={() => onResume(p)} title="Pick up the setup wizard where it stopped">
            <Settings2 size={12} />
            Finish setup
          </Button>
        )}
        {p && canDeploy && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => onDeploy(p)}
            disabled={p.paused || deployBusy || (isGithub && !p.desiredBranch)}
            title={p.paused ? "Resume the instance to deploy it"
              : isGithub ? p.desiredBranch ? `Deploy ${p.desiredBranch} from GitHub` : "Choose a branch on the instance page"
              : "Deploy from the uploaded files"}
          >
            {deployBusy ? <Loader size={12} className="spin" /> : <RefreshCw size={12} />}
            Deploy
          </Button>
        )}
      </td>
    </tr>
  );
}
