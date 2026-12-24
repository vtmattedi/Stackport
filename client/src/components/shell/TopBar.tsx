import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, Loader, Search } from "lucide-react";
import { useCloseWatcher } from "../../hooks/useCloseWatcher";
import { openCommandPalette, PALETTE_SHORTCUT } from "../CommandPalette";
import { ActionsPanel, useRunningActions } from "../RunningActions";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import styles from "./Shell.module.scss";
import { useCrumbs } from "./useShell";

export function TopBar() {
  const crumbs = useCrumbs();
  const parent = crumbs[crumbs.length - 2];
  // On a phone the bottom bar already leads to a destination, so Back is only for pages below one.
  const back = parent?.to && /^\/(projects|peers|settings)/.test(parent.to) ? parent : undefined;
  return (
    <header className={styles.topbar}>
      {back?.to && <Link to={back.to} className={styles.back} aria-label={`Back to ${back.label}`}><ArrowLeft size={20} /></Link>}
      <nav aria-label="Breadcrumb" className={styles.crumbs}>
        <ol>
          {crumbs.map((crumb, index) => (
            <Fragment key={index}>
              {index > 0 && <li aria-hidden="true" className={styles.crumbGap}>/</li>}
              <li className={index === crumbs.length - 1 ? styles.crumbCurrent : styles.crumbParent}>
                {crumb.to && index < crumbs.length - 1 ? <Link to={crumb.to}>{crumb.label}</Link> : <span aria-current="page">{crumb.label}</span>}
              </li>
            </Fragment>
          ))}
        </ol>
      </nav>
      <RunningButton />
      <button type="button" className={styles.search} onClick={(event) => openCommandPalette(event.currentTarget)} aria-label="Search or run an action" aria-keyshortcuts="Control+K Meta+K">
        <Search size={17} />
        <span>Search or run an action</span>
        <kbd>{PALETTE_SHORTCUT}</kbd>
      </button>
    </header>
  );
}

/** Only there while the server is working, so it never competes with the page. */
function RunningButton() {
  const [open, setOpen] = useState(false);
  const running = useRunningActions();
  useCloseWatcher(open, () => setOpen(false));
  if (running.length === 0 && !open) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={styles.running} aria-label={`${running.length} running`}>
          <Loader size={16} className={running.length > 0 ? "spin" : undefined} />
          <span>{running.length}<span className={styles.runningWord}> running</span></span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[70dvh] w-80 overflow-y-auto p-2"><ActionsPanel onNavigate={() => setOpen(false)} /></PopoverContent>
    </Popover>
  );
}
