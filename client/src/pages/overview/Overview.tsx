import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Loader } from "lucide-react";
import { TimeAgo } from "../../components/TimeAgo";
import { useSystem } from "../../context/SystemContext";
import { useHomeStatus } from "../../hooks/useHomeStatus";
import { buildHomeModel } from "../../lib/homeStatus";
import { headline, needs, summarizeProject } from "../../lib/overview";
import { cn } from "../../lib/utils";
import { FirstRun } from "../projects/FirstRun";
import { ComingUp } from "./ComingUp";
import { LiveMap } from "./LiveMap";
import { NeedsYou } from "./NeedsYou";
import { RecentActivity } from "./RecentActivity";
import { Vitals } from "./Vitals";
import styles from "./Overview.module.scss";

/** The first page: is everything up, what needs a hand, and what is going on. */
export default function Overview() {
  const navigate = useNavigate();
  const { projects, instances, system } = useSystem();
  const { report, connected, unavailable, age, stale } = useHomeStatus();
  const model = useMemo(() => report ? buildHomeModel(report, stale) : null, [report, stale]);
  const observed = useMemo(() => new Map(model?.projects.map((project) => [project.id, project] as const)), [model]);
  const summaries = useMemo(() => new Map((projects ?? []).map((project) => [project.id, summarizeProject(project.instances, observed)] as const)), [projects, observed]);
  const todo = useMemo(() => model
    ? needs(model.alerts, observed, new Map((instances ?? []).map((instance) => [instance.id, instance])), system?.docker.stacks ?? [])
    : [], [model, observed, instances, system]);

  if (projects === null || (!report && !unavailable && connected)) return <main className="main main-wide"><div className="empty" role="status"><Loader size={18} className="spin" /> Reading the state of the projects…</div></main>;
  if (projects.length === 0) return <main className="main main-wide"><FirstRun onAdd={() => navigate("/projects?new=1")} /></main>;

  const { title, detail } = headline([...summaries.values()]);
  const sources = stale ? [] : Object.entries(report?.telemetry ?? {}).filter(([, source]) => source.error);
  return (
    <main className={cn("main main-wide", styles.page)}>
      <header className={styles.heading}>
        <h1>{title}</h1>
        {detail && <p>{detail[0]!.toUpperCase() + detail.slice(1)}.</p>}
      </header>

      {stale && <p className={styles.notice} role="status">
        {!connected ? "The connection to the server was lost. Trying again." : "The server has not reported the state of the projects."}
        {age !== null && ` What you see is about ${Math.round(age)} seconds old.`} <Link to="/server/health">Open server health</Link>
      </p>}
      {sources.filter(([name]) => name !== "ingressRequests").map(([name, source]) => <p className={styles.notice} role="status" key={name}>
        {source.error}{source.lastSuccessAt && <> It last worked <TimeAgo ts={source.lastSuccessAt} />.</>}
      </p>)}

      <div className={styles.hero}>
        <LiveMap projects={projects} summaries={summaries} observed={observed} unmeasured={sources.some(([name]) => name === "ingressRequests")} />
        <NeedsYou needs={todo} stale={stale} instances={instances ?? []} />
      </div>
      <Vitals />
      <div className={styles.two}>
        <RecentActivity />
        <ComingUp certificates={system?.certbot.entries} reclaimable={system?.docker.diskUsage.find(({ type }) => type === "Build Cache")?.reclaimable} />
      </div>
    </main>
  );
}
