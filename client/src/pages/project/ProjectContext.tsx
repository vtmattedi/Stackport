import { createContext, useContext } from "react";
import type { ActionSummary, ComposeStack, Instance, ProjectDomain, ProjectView } from "../../api/types";
import type { HomeProject } from "../../lib/homeStatus";
import type { ProjectStatusKind } from "../../lib/projectStatus";
import type { ProjectTab } from "../../lib/projectRoutes";

type Updater<T> = T | ((current: T) => T);

/** What every tab of a project's page works with: one instance, and the project around it. */
export interface ProjectPageState {
  project: ProjectView;
  instance: Instance;
  setInstance: (next: Updater<Instance | null>) => void;
  /** Every instance of the project, the primary one first. */
  siblings: Instance[];
  domains: ProjectDomain[];
  setDomains: (next: Updater<ProjectDomain[]>) => void;
  status: ProjectStatusKind;
  observed: HomeProject | undefined;
  /** Null until Docker's state has arrived. */
  docker: { available: boolean; reason: string | null; stack: ComposeStack | null } | null;
  /** What is building or deploying now; only one thing can at a time. */
  running: ActionSummary | null;
  /** The address of a tab, for this same instance. */
  path: (tab?: ProjectTab, section?: string) => string;
}

const ProjectPageContext = createContext<ProjectPageState | null>(null);
export const ProjectPageProvider = ProjectPageContext.Provider;

export function useProjectPage(): ProjectPageState {
  const state = useContext(ProjectPageContext);
  if (!state) throw new Error("Used outside a project's page");
  return state;
}
