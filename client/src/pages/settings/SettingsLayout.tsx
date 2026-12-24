import { NavLink, Navigate, Outlet, useLocation } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { SubShellSectionHeader } from "../../components/SubShell";
import { usePhone } from "../../hooks/useMediaQuery";
import { SETTINGS_SECTIONS } from "../../lib/navigation";
import styles from "./SettingsLayout.module.scss";

export default function SettingsLayout() {
  const { pathname } = useLocation();
  const phone = usePhone();
  const active = SETTINGS_SECTIONS.find(({ path }) => pathname.startsWith(`/settings/${path}`));

  // An address that is not a section: the route below it knows where that went.
  if (!active && pathname.replace(/\/$/, "") !== "/settings") return <Outlet />;
  // A phone shows the list first and then the section; a desktop has room for both.
  if (!active && !phone) return <Navigate to="/settings/notifications" replace />;
  return (
    <main className="main main-wide">
      <h1 className="sr-only">Settings</h1>
      <div className={styles.layout}>
        {(!phone || !active) && (
          <nav className={styles.nav} aria-label="Settings sections">
            {SETTINGS_SECTIONS.map(({ path, label, icon: Icon, description }) => (
              <NavLink key={path} to={`/settings/${path}`}>
                <Icon size={18} />
                <span>{label}{phone && <small>{description}</small>}</span>
                {phone && <ChevronRight size={16} />}
              </NavLink>
            ))}
          </nav>
        )}
        {active && (
          <div className={styles.body}>
            <SubShellSectionHeader title={active.label} description={active.description} />
            <Outlet />
          </div>
        )}
      </div>
    </main>
  );
}
