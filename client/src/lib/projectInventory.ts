import type { Instance, ProjectClassification, ProjectDomain, ProjectView } from "../api/types";

/**
 * A project as the inventory lists it: one entry per project, with the facts of its primary instance on the row
 * and every instance's environment and domains available to search and filters.
 */
export type ProjectInventoryItem = Omit<ProjectView, "classification"> & {
  /** Purpose and tags are the project's; the environment shown is the primary instance's. */
  classification: ProjectClassification | null;
  /** Every environment the project has an instance in. */
  environments: string[];
  primary: Instance | null;
  secondary: Instance[];
  domains: ProjectDomain[];
};

export function toInventoryItem(project: ProjectView): ProjectInventoryItem {
  const primary = project.instances.find((instance) => instance.isPrimary) ?? project.instances[0] ?? null;
  const environments = [...new Set(project.instances.flatMap((instance) => instance.classification?.environment?.trim() || []))];
  const purpose = project.classification?.purpose ?? null;
  const tags = project.classification?.tags ?? [];
  const environment = primary?.classification?.environment ?? null;
  return {
    ...project,
    classification: purpose || tags.length || environment ? { purpose, environment, tags } : null,
    environments: primary?.classification?.environment ? [primary.classification.environment, ...environments.filter((value) => value !== primary.classification?.environment)] : environments,
    primary,
    secondary: project.instances.filter((instance) => instance !== primary),
    domains: project.instances.flatMap((instance) => instance.domains ?? []),
  };
}
