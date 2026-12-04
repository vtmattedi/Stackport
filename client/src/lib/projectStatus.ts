import type { ComposeStack, Project } from "../api/types";
import type { HomeProject } from "./homeStatus";

export type ProjectStatusKind = "not-deployed" | "down" | "problem" | "ready" | "paused" | "unknown";

function slugify(value: string): string {
  const slug = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug || "project";
}

export function expectedComposeProjectName(project: Pick<Project, "id" | "name">): string {
  return `${project.id}-${slugify(project.name)}`;
}

export function findProjectStack(
  project: Pick<Project, "id" | "name">,
  stacks: ComposeStack[],
): ComposeStack | null {
  const expectedName = expectedComposeProjectName(project);
  return stacks.find((stack) => (
    stack.name === expectedName ||
    stack.configFiles.some((file) => file.split(/[\\/]+/).includes(expectedName)) ||
    stack.containers.some((c) => (
      c.name.startsWith(`${expectedName}-`) || c.name.startsWith(`${expectedName}_`)
    ))
  )) ?? null;
}

/** Containers that participate in project readiness. One-shot/helper services can
 * opt out with the Compose label com.stackport.health.ignore=true. */
export function healthMonitoredContainers(dockerStack: ComposeStack | null) {
  return dockerStack?.containers.filter((container) => !container.healthCheckIgnored) ?? [];
}

export function explainProjectStatus(project: HomeProject | undefined): string {
  if (!project || project.displayState === "unknown") return "Current project status is unavailable.";
  if (project.displayState === "paused") return "Paused by an operator. Health checks and automatic deploys are suspended.";
  if (project.alerts.length > 0) return project.alerts.map((alert) => alert.message).join(" ");
  if (project.displayState === "not-deployed") return "Docker reports no health-monitored containers for this project.";
  const { running, total } = project.containers;
  const health = project.health === "ok" ? "Health check passed." : "No health check configured.";
  return running + " of " + total + " monitored containers running. " + health;
}

export function projectStatusLabel(status: ProjectStatusKind): string {
  switch (status) {
    case "not-deployed": return "Not deployed";
    case "down": return "Down";
    case "problem": return "Problem";
    case "ready": return "Ready";
    case "paused": return "Paused";
    case "unknown": return "Unconfirmed";
  }
}
