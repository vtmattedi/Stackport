import { useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { LogOut, Menu, Search } from "lucide-react";
import { DESTINATIONS, destinationFor } from "../../lib/navigation";
import { projectStatusLabel } from "../../lib/projectStatus";
import { openCommandPalette } from "../CommandPalette";
import { ProjectGlyph } from "../ProjectGlyph";
import { Panel } from "../ui/panel";
import { ServerList } from "./ServerSwitcher";
import styles from "./Shell.module.scss";
import { useProjectSummary, useSignOut } from "./useShell";

const BAR = ["/overview", "/projects", "/activity", "/server"];
const onBar = DESTINATIONS.filter(({ path }) => BAR.includes(path));
const inMenu = DESTINATIONS.filter(({ path }) => !BAR.includes(path));

/** The phone's navigation: the four busiest pages, and a sheet with the rest. */
export function BottomBar() {
  const { pathname } = useLocation();
  const active = destinationFor(pathname);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const searching = useRef(false);
  const { pinned, attention } = useProjectSummary();
  const signOut = useSignOut();
  const close = () => setOpen(false);

  return (
    <nav className={styles.bottombar} aria-label="Main">
      {onBar.map(({ path, label, icon: Icon }) => (
        <Link key={path} to={path} aria-current={active?.path === path ? "page" : undefined}>
          <span className={styles.barIcon}><Icon size={21} />{path === "/overview" && attention > 0 && <span className={styles.barCount}>{attention}</span>}</span>
          {label}
        </Link>
      ))}
      <button ref={trigger} type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-current={active && !BAR.includes(active.path) ? "page" : undefined}>
        <Menu size={21} />Menu
      </button>
      <Panel open={open} onOpenChange={setOpen} title="Menu" hideTitle contentProps={{
        onCloseAutoFocus: (event) => {
          if (!searching.current || !trigger.current) return;
          searching.current = false;
          event.preventDefault();
          openCommandPalette(trigger.current);
        },
      }}>
        <button type="button" className={styles.sheetSearch} onClick={() => { searching.current = true; close(); }}>
          <Search size={18} />Search or run an action
        </button>
        <div className={styles.sheetGrid}>
          {inMenu.map(({ path, label, icon: Icon }) => (
            <Link key={path} to={path} onClick={close} aria-current={active?.path === path ? "page" : undefined}><Icon size={20} />{label}</Link>
          ))}
        </div>
        {pinned.length > 0 && <>
          <h3 className={styles.sheetHeading}>Pinned</h3>
          <div className={styles.menuList}>
            {pinned.map((project) => (
              <Link key={project.id} to={`/projects/${project.id}`} className={styles.menuItem} onClick={close}>
                <ProjectGlyph status={project.status} plates={Math.min(2, project.plates)} size={22} />
                <span className={styles.menuLabel}>{project.name}</span>
                <span className="muted-text">{projectStatusLabel(project.status)}</span>
              </Link>
            ))}
          </div>
        </>}
        <h3 className={styles.sheetHeading}>Servers</h3>
        <ServerList onNavigate={close} />
        <div className={styles.divider} />
        <button type="button" className={styles.menuItem} onClick={signOut}><LogOut size={18} /><span className={styles.menuLabel}>Sign out</span></button>
      </Panel>
    </nav>
  );
}
