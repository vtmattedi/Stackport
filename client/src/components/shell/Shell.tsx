import { useEffect, type ReactNode } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { useLocalStorageState } from "../../hooks/useLocalStorageState";
import { useMediaQuery, usePhone } from "../../hooks/useMediaQuery";
import { useKeyboardOpen } from "../../hooks/useKeyboardOpen";
import { useStatusFeed } from "../../hooks/useLocalTelemetry";
import { useNotificationLinks } from "../../hooks/useNotificationLinks";
import { BottomBar } from "./BottomBar";
import { Sidebar } from "./Sidebar";
import styles from "./Shell.module.scss";
import { TopBar } from "./TopBar";
import { useCrumbs } from "./useShell";

/** The frame around every signed-in page. */
export function Shell({ children }: { children: ReactNode }) {
  const phone = usePhone();
  const narrow = useMediaQuery("(max-width: 1100px)");
  // null until someone chooses: a small window starts collapsed, a normal one open.
  const [choice, setChoice] = useLocalStorageState<boolean | null>("sidebar-collapsed", null);
  const collapsed = choice ?? narrow;
  useKeyboardOpen(phone);
  useNotificationLinks();
  useStatusFeed();
  const { pathname, hash } = useLocation();
  const arrival = useNavigationType();
  const crumbs = useCrumbs();
  const title = crumbs[crumbs.length - 1]?.label;

  useEffect(() => { document.title = title ? `${title} · Stackport` : "Stackport"; }, [title]);
  // Going back returns to the place that was left; the browser does that by itself.
  useEffect(() => { if (!hash && arrival !== "POP") window.scrollTo(0, 0); }, [pathname]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => scrollToHash(hash), [pathname, hash]);

  return (
    <div className={styles.shell}>
      <a href="#content" className={styles.skip}>Skip to content</a>
      {!phone && <Sidebar collapsed={collapsed} onToggle={() => setChoice(!collapsed)} />}
      <div className={styles.column}>
        <TopBar />
        <div id="content" tabIndex={-1} className={styles.content}>{children}</div>
      </div>
      {phone && <BottomBar />}
    </div>
  );
}

/** Pages load their own data, so the target of a link may only exist a moment after the page does. */
function scrollToHash(hash: string): (() => void) | undefined {
  let id: string;
  try { id = decodeURIComponent(hash.slice(1)); } catch { return; }
  if (!id || id === "content") return;
  const started = Date.now();
  const timer = window.setInterval(() => {
    const target = document.getElementById(id);
    if (target) target.scrollIntoView({ block: "start" });
    if (target || Date.now() - started > 4_000) window.clearInterval(timer);
  }, 100);
  return () => window.clearInterval(timer);
}
