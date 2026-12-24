import type { ProjectDeploy, ProjectDeploymentRevision } from "../api/types";

export type DeploymentState = "running" | "live" | "previous" | "failed" | "cancelled" | "interrupted";

/** One line of a project's history: the run, and the version it produced. */
export interface DeploymentEntry {
  key: string;
  state: DeploymentState;
  /** The action that ran, when it is still on record. */
  deploy: ProjectDeploy | null;
  /** The version it produced, when it got that far. */
  revision: ProjectDeploymentRevision | null;
  sha: string | null;
  branch: string | null;
  at: string;
  /** Whether Restore can bring this version back. */
  restorable: boolean;
}

/** A version is recorded while its run is going, or a moment after. Never before it: that one belongs to the run before. */
const SLACK_MS = 60_000;
/** Times are kept in whole seconds in places. */
const ROUNDING_MS = 1_000;

/** A version the server would accept to restore, as far as the client can tell; the server also compares the stored Compose files. */
export function isRestorable(revision: ProjectDeploymentRevision, live: ProjectDeploymentRevision | null): boolean {
  if (revision.status !== "superseded" || !revision.commitSha || !revision.composeFileName) return false;
  return !live || revision.commitSha !== live.commitSha || revision.composeFileName !== live.composeFileName;
}

function belongsTo(revision: ProjectDeploymentRevision, deploy: ProjectDeploy): boolean {
  if (deploy.commitSha && revision.commitSha && deploy.commitSha !== revision.commitSha) return false;
  const at = Date.parse(revision.createdAt);
  const start = Date.parse(deploy.createdAt);
  const end = deploy.completedAt ? Date.parse(deploy.completedAt) : Infinity;
  return at >= start - ROUNDING_MS && at <= end + SLACK_MS;
}

function stateOf(deploy: ProjectDeploy | null, revision: ProjectDeploymentRevision | null): DeploymentState {
  if (deploy?.status === "running") return "running";
  if (revision?.status === "active") return "live";
  if (deploy && deploy.status !== "success") return deploy.status;
  if (revision?.status === "failed") return "failed";
  return "previous";
}

/**
 * Runs and versions as one list, newest first. The server keeps them apart (a run's log is deleted
 * after a while, a version is kept for restoring), but to a person they are the same event.
 */
export function deploymentHistory(deploys: ProjectDeploy[], revisions: ProjectDeploymentRevision[]): DeploymentEntry[] {
  const live = revisions.find((revision) => revision.status === "active") ?? null;
  const left = new Set(revisions);
  const entries: DeploymentEntry[] = deploys.map((deploy) => {
    let match: ProjectDeploymentRevision | null = null;
    for (const revision of left) {
      if (!belongsTo(revision, deploy)) continue;
      const closer = !match || distance(revision, deploy) < distance(match, deploy);
      if (closer) match = revision;
    }
    if (match) left.delete(match);
    return entry(deploy, match, live);
  });
  for (const revision of left) entries.push(entry(null, revision, live));
  return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

function distance(revision: ProjectDeploymentRevision, deploy: ProjectDeploy): number {
  return Math.abs(Date.parse(revision.createdAt) - Date.parse(deploy.completedAt ?? deploy.createdAt));
}

function entry(deploy: ProjectDeploy | null, revision: ProjectDeploymentRevision | null, live: ProjectDeploymentRevision | null): DeploymentEntry {
  return {
    key: deploy ? `run-${deploy.id}` : `version-${revision!.id}`,
    state: stateOf(deploy, revision),
    deploy, revision,
    sha: revision?.commitSha ?? deploy?.commitSha ?? null,
    branch: revision?.branch ?? deploy?.branch ?? null,
    at: deploy?.createdAt ?? revision!.createdAt,
    restorable: !!revision && isRestorable(revision, live),
  };
}
