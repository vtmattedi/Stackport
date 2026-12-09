import type { Project } from "../api/types";

export type SourceControlView = "connection" | "triggers" | "deliveries";

export function sourceControlPath(view: SourceControlView, projectId?: number | string) {
  const params = new URLSearchParams();
  if (view !== "connection") params.set("view", view);
  if (projectId !== undefined) params.set("project", String(projectId));
  return "/settings/github" + (params.size ? "?" + params.toString() : "");
}

export function projectTriggerLabel(project: Project): string {
  if (project.sourceType !== "github" || !project.githubRepo || project.deployTrigger === "manual") return "Manual deployment";
  if (project.githubAuthMode === "app" && project.githubDeployOn === "release") return "GitHub App · Published release";
  if (!project.autoDeployBranch) return "No automatic branch selected";
  if (project.githubAuthMode === "app") return project.githubDeployOn === "ci"
    ? "GitHub App · Deploy after checks pass"
    : "GitHub App · Push to " + project.autoDeployBranch;
  return project.deployTrigger === "webhook" ? "Repository webhook · Push to " + project.autoDeployBranch
    : "GitHub poller · " + project.autoDeployBranch;
}
