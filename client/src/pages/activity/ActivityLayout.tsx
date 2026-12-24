import { Outlet, useLocation } from "react-router-dom";
import { LinkTabs } from "../../components/SubShell";
import { ACTIVITY_SECTIONS } from "../../lib/navigation";
import shell from "../../components/SubShell.module.scss";

/** What happened here, what GitHub sent, and what Stackport told people. */
export default function ActivityLayout() {
  const { pathname } = useLocation();
  const current = ACTIVITY_SECTIONS.find(({ path }) => pathname === `/activity/${path}`)?.path ?? "timeline";
  return (
    <main className="main">
      <h1 className="sr-only">Activity</h1>
      <div className={shell.tabRow}>
        <LinkTabs label="Activity sections" tabs={ACTIVITY_SECTIONS.map(({ path, label }) => ({ to: path === "timeline" ? "/activity" : `/activity/${path}`, label, active: path === current }))} />
      </div>
      <div className={shell.body}><Outlet /></div>
    </main>
  );
}
