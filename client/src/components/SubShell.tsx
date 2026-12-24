import { useEffect, useRef, type ReactNode } from "react";
import { Link, NavLink, Outlet } from "react-router-dom";
import type { LucideIcon } from "lucide-react";
import type { Section } from "../lib/navigation";
import { cn } from "../lib/utils";
import styles from "./SubShell.module.scss";

interface SubShellProps {
  title: string;
  /** Sections link to `${basePath}/${section.path}`. */
  basePath: string;
  sections: readonly Section[];
  /** Counts or warnings beside a section's name, by path. */
  badges?: Partial<Record<string, ReactNode>>;
  /** Page-level controls, at the end of the tab row. */
  actions?: ReactNode;
  /** Shown under the tabs and above the active section. */
  toolbar?: ReactNode;
  children?: ReactNode;
}

/** A destination split into tabs: Domains, Traffic and Server. The top bar already names the page. */
export default function SubShell({ title, basePath, sections, badges, actions, toolbar, children }: SubShellProps) {
  return (
    <main className="main main-wide">
      <h1 className="sr-only">{title}</h1>
      <div className={styles.tabRow}>
        <LinkTabs label={`${title} sections`} tabs={sections.map(({ path, label }) => ({ to: `${basePath}/${path}`, label, badge: badges?.[path] }))} />
        {actions && <div className={styles.actions}>{actions}</div>}
      </div>
      {toolbar}
      <div className={styles.body}>{children ?? <Outlet />}</div>
    </main>
  );
}

export interface LinkTab { to: string; label: string; badge?: ReactNode; active?: boolean; count?: number }

/** Tabs that are addresses, so they can be bookmarked and Back works. The current one is kept in view on a phone. */
export function LinkTabs({ label, tabs }: { label: string; tabs: LinkTab[] }) {
  const list = useRef<HTMLElement>(null);
  const current = tabs.findIndex((tab) => tab.active);
  useEffect(() => {
    const nav = list.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (nav && active) nav.scrollTo({ left: active.offsetLeft - (nav.clientWidth - active.clientWidth) / 2 });
  });
  return (
    <nav ref={list} className={styles.tabs} aria-label={label}>
      {tabs.map(({ to, label: name, badge, active }, index) => {
        const content = <>{name}{badge}</>;
        return active === undefined
          ? <NavLink key={to} to={to} className={styles.tab}>{content}</NavLink>
          : <Link key={to} to={to} className={styles.tab} aria-current={index === current ? "page" : undefined}>{content}</Link>;
      })}
    </nav>
  );
}

interface SubShellSectionHeaderProps {
  title: ReactNode;
  icon?: LucideIcon;
  /** Small inline details beside the title: versions, status chips. */
  meta?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}

/** Title row at the top of a section body, so every section opens the same way. */
export function SubShellSectionHeader({ title, icon: Icon, meta, description, actions }: SubShellSectionHeaderProps) {
  return (
    <div className={styles.sectionHeader}>
      <div className={styles.sectionHeading}>
        <div className={styles.sectionTitleRow}>
          <h2 className={styles.sectionTitle}>{Icon && <Icon size={16} />}{title}</h2>
          {meta}
        </div>
        {description && <p className={styles.sectionDescription}>{description}</p>}
      </div>
      {actions && <div className={cn(styles.actions, styles.sectionActions)}>{actions}</div>}
    </div>
  );
}
