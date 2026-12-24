/** The project page's tabs, each at /projects/:id/:tab. Kept free of React so tests can import it. */
export const PROJECT_TABS = [
  { id: "overview", label: "Overview" },
  { id: "deployments", label: "Deployments" },
  { id: "logs", label: "Logs" },
  { id: "variables", label: "Variables" },
  { id: "domains", label: "Domains and ports" },
  { id: "settings", label: "Settings" },
] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number]["id"];

/** Tab names from when a project and its instances had separate pages. */
const OLD_TABS: Record<string, ProjectTab> = {
  instances: "overview", branches: "overview", deploys: "deployments", environment: "variables", tcp: "domains",
};

/** The tab an address names, or null when it names none. `moved` is set for a name that changed. */
export function resolveProjectTab(raw: string | undefined): { tab: ProjectTab; moved: boolean } | null {
  if (raw === undefined || raw === "") return { tab: "overview", moved: false };
  const current = PROJECT_TABS.find((tab) => tab.id === raw);
  if (current) return { tab: current.id, moved: false };
  const renamed = OLD_TABS[raw];
  return renamed ? { tab: renamed, moved: true } : null;
}

export interface ProjectTarget {
  projectId: number;
  /** The instance; the primary one needs no mention in the address. */
  id: number;
  isPrimary: boolean;
}

/** The address of one instance's tab on its project's page. `section` is a settings section to scroll to. */
export function projectPath(target: ProjectTarget, tab: ProjectTab = "overview", section?: string): string {
  const path = tab === "overview" ? `/projects/${target.projectId}` : `/projects/${target.projectId}/${tab}`;
  return `${path}${target.isPrimary ? "" : `?instance=${target.id}`}${section ? `#${section}` : ""}`;
}
