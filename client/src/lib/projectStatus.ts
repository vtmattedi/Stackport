import type { ComposeStack, Instance } from "../api/types";
import { sentence, type HomeProject } from "./homeStatus";

export type ProjectStatusKind = "not-deployed" | "down" | "problem" | "starting" | "ready" | "paused" | "unknown";

/** The Compose project name is stored with the instance and never recomputed from a name. */
export function expectedComposeProjectName(project: Pick<Instance, "composeName">): string {
  return project.composeName;
}

export function findProjectStack(
  project: Pick<Instance, "composeName">,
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

/** What stands behind the state, for the line beside it: why it is not live, or what else is wrong. Null when the label says it all. */
export function explainProjectStatus(project: HomeProject | undefined): string | null {
  if (!project || project.displayState === "unknown") return null;
  // The state's own alerts repeat its reason.
  const others = project.alerts.filter(({ code }) => !["project_down", "project_unhealthy", "home_project_state"].includes(code)).map(({ message }) => message);
  const own = project.displayState === "ready" || !project.reason ? [] : [sentence(project.reason)];
  return [...own, ...others].join(" ") || null;
}

/** Live, but only as far as its containers and the proxy tell: nothing asks the app itself. */
export const isUnchecked = (project: HomeProject | undefined): boolean => project?.displayState === "ready" && project.health === "none";

export function projectStatusLabel(status: ProjectStatusKind): string {
  switch (status) {
    case "not-deployed": return "Not deployed";
    case "down": return "Down";
    case "problem": return "Unstable";
    case "starting": return "Starting";
    case "ready": return "Live";
    case "paused": return "Paused";
    case "unknown": return "Unconfirmed";
  }
}

/** What a project shows when it has several instances: the state of its primary one. The others are shown beside it,
 *  so a preview that was never deployed does not make a live project look undeployed. */
export function projectStatus(
  instances: Pick<Instance, "id" | "isPrimary">[],
  statusOf: (instanceId: number) => ProjectStatusKind | undefined,
): ProjectStatusKind {
  const primary = instances.find((instance) => instance.isPrimary) ?? instances[0];
  return (primary && statusOf(primary.id)) ?? "unknown";
}
