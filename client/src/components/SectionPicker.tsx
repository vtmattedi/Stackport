import { Fragment, useState, type ReactNode } from "react";
import { Check, ChevronsUpDown, type LucideIcon } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import styles from "./SectionPicker.module.scss";

export interface SectionPickerItem {
  href: string;
  label: string;
  icon?: LucideIcon;
  status?: "ok" | "fail";
  group?: string;
  badge?: ReactNode;
}

/** Route navigation for narrow displays. The current section stays visible
 *  while the full list can scroll independently of the page. */
export function SectionPicker({ label, sections }: { label: string; sections: readonly SectionPickerItem[] }) {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const current = sections.find(({ href }) => pathname === href || pathname.startsWith(`${href}/`)) ?? sections[0];
  if (!current) return null;
  const Icon = current.icon;

  return <div className={styles.picker}>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={styles.trigger} aria-label={`${label}: ${current.label}`}>
          {Icon && <Icon size={16} data-status={current.status} aria-hidden="true" />}
          <span className={styles.label}>{current.label}</span>
          {current.badge}
          <ChevronsUpDown size={15} aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent className={styles.menu} align="end" collisionPadding={{ top: 12, bottom: 72, left: 12, right: 12 }}
        aria-label={label} onOpenAutoFocus={(event) => {
          const active = (event.currentTarget as HTMLElement).querySelector<HTMLElement>('[aria-current="page"]');
          if (!active) return;
          event.preventDefault();
          active.focus();
        }}>
        <nav aria-label={label}>
          {sections.map(({ href, label, icon: ItemIcon, status, group, badge }, index) => (
            <Fragment key={href}>
              {group && group !== sections[index - 1]?.group && <div className={styles.group}>{group}</div>}
              <Link to={href} className={styles.link} aria-current={href === current.href ? "page" : undefined} onClick={() => setOpen(false)}>
                {ItemIcon && <ItemIcon size={15} data-status={status} aria-hidden="true" />}
                <span className={styles.label}>{label}</span>
                {badge}
                {href === current.href && <Check size={15} aria-hidden="true" />}
              </Link>
            </Fragment>
          ))}
        </nav>
      </PopoverContent>
    </Popover>
  </div>;
}
