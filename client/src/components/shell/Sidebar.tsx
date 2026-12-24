import { Link, useLocation } from "react-router-dom";
import { LogOut, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { destinationFor, DESTINATIONS } from "../../lib/navigation";
import { projectStatusLabel } from "../../lib/projectStatus";
import { cn } from "../../lib/utils";
import { StackPortBrand } from "../../logo/StackPortBrand";
import { ProjectGlyph } from "../ProjectGlyph";
import { ServerSwitcher } from "./ServerSwitcher";
import styles from "./Shell.module.scss";
import { useProjectSummary, useSignOut } from "./useShell";

export function Sidebar({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const { pathname } = useLocation();
  const active = destinationFor(pathname);
  const { pinned, attention } = useProjectSummary();
  const signOut = useSignOut();
  const Toggle = collapsed ? PanelLeftOpen : PanelLeftClose;

  return (
    <aside className={cn(styles.sidebar, collapsed && styles.collapsed)}>
      <Link to="/overview" className={styles.brand} aria-label="Stackport overview">
        <StackPortBrand iconSize={26} wordmarkClassName={styles.wordmark} />
      </Link>
      <ServerSwitcher collapsed={collapsed} />
      <nav className={styles.nav} aria-label="Main">
        {DESTINATIONS.map(({ path, label, icon: Icon }) => (
          <Link key={path} to={path} className={styles.link} aria-current={active?.path === path ? "page" : undefined} title={collapsed ? label : undefined}>
            <Icon size={17} />
            <span className={styles.linkLabel}>{label}</span>
            {path === "/overview" && attention > 0 && <span className={styles.count} aria-label={`${attention} ${attention === 1 ? "project needs" : "projects need"} attention`}>{attention}</span>}
          </Link>
        ))}
        {pinned.length > 0 && <div className={styles.navHeading}>Pinned</div>}
        {pinned.map((project) => (
          <Link key={project.id} to={`/projects/${project.id}`} className={styles.link} title={collapsed ? `${project.name}: ${projectStatusLabel(project.status)}` : undefined}
            aria-current={pathname.startsWith(`/projects/${project.id}/`) || pathname === `/projects/${project.id}` ? "true" : undefined}>
            <ProjectGlyph status={project.status} plates={Math.min(2, project.plates)} size={18} />
            <span className={styles.linkLabel}>{project.name}</span>
            {project.status !== "ready" && <span className="sr-only">, {projectStatusLabel(project.status)}</span>}
          </Link>
        ))}
      </nav>
      <div className={styles.sidebarFooter}>
        <button type="button" className={styles.link} onClick={signOut} title={collapsed ? "Sign out" : undefined}>
          <LogOut size={17} /><span className={styles.linkLabel}>Sign out</span>
        </button>
        <button type="button" className={cn(styles.link, styles.toggle)} onClick={onToggle} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
          <Toggle size={17} />
        </button>
      </div>
    </aside>
  );
}
