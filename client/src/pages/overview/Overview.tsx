import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Loader } from "lucide-react";
import { StatusAge } from "../../components/StatusAge";
import { TimeAgo } from "../../components/TimeAgo";
import { useSystem } from "../../context/SystemContext";
import { useSocket } from "../../context/SocketContext";
import { useLocalTelemetry } from "../../hooks/useLocalTelemetry";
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
  const { connected } = useSocket();
  const { query, report, age, stale, checking, model, projects: observed } = useLocalTelemetry();
  const summaries = useMemo(() => new Map((projects ?? []).map((project) => [project.id, summarizeProject(project.instances, observed)] as const)), [projects, observed]);
  const todo = useMemo(() => model
    ? needs(model.alerts, observed, new Map((instances ?? []).map((instance) => [instance.id, instance])), system?.docker.stacks ?? [])
    : [], [model, observed, instances, system]);

  if (projects === null || (!report && !query.isError)) return <main className="main main-wide"><div className="empty" role="status"><Loader size={18} className="spin" /> Reading the state of the projects…</div></main>;
  if (projects.length === 0) return <main className="main main-wide"><FirstRun onAdd={() => navigate("/projects?new=1")} /></main>;

  const { title, detail } = headline([...summaries.values()], stale && !checking);
  const sources = stale ? [] : Object.entries(report?.telemetry ?? {}).filter(([, source]) => source.error);
  return (
    <main className={cn("main main-wide", styles.page)}>
      <header className={styles.heading}>
        <h1>{title}</h1>
        {detail && <p>{detail[0]!.toUpperCase() + detail.slice(1)}.</p>}
        <StatusAge stale={stale} age={age} checking={checking} />
      </header>

      {stale && !checking && <p className={styles.notice} role="status">
        {!connected ? "The connection to the server was lost. Trying again." : "The server has not reported the state of the projects."}{" "}
        <Link to="/server/health">Open server health</Link>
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
