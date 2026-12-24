import { Link } from "react-router-dom";
import { Rocket } from "lucide-react";
import { useDeployPanel } from "../../components/deploy/DeployPanel";
import { Button } from "../../components/ui/button";
import { Prose } from "../../components/ui/text";
import { ContainersCard } from "./ContainersCard";
import { DeploymentList } from "./DeploymentList";
import { PolicyViolations } from "./PolicyViolations";
import { useProjectPage } from "./ProjectContext";
import { ResourceUsageCard } from "./ResourceUsageCard";
import { TrafficPath } from "./TrafficPath";
import { useDeploymentHistory } from "./useProjectData";
import styles from "./ProjectPage.module.scss";

const RECENT = 5;

/** How the project is doing: whether traffic gets to it, what it uses, what runs and what changed. */
export default function OverviewTab() {
  const { instance, path, docker, running } = useProjectPage();
  const { entries, loading } = useDeploymentHistory(instance.id);
  const openPanel = useDeployPanel();
  const never = !loading && entries.length === 0 && docker?.available === true && !docker.stack && !running;
  return (
    <>
      <PolicyViolations projectId={instance.id} />
      {never && (
        <section className={styles.first}>
          <div><h2>Ready for its first deploy</h2>
            <Prose>{instance.sourceType === "github" ? <>Stackport fetches <span className="mono">{instance.githubRepo}</span>, builds it and starts its containers.</> : "Stackport builds the uploaded files and starts their containers."} Check the variables first if it needs any.</Prose></div>
          <div className="form-actions">
            <Button asChild variant="outline"><Link to={path("variables")}>Set variables</Link></Button>
            <Button type="button" onClick={() => openPanel({ mode: "deploy", instance })}><Rocket size={14} />Deploy</Button>
          </div>
        </section>
      )}
      <div className={styles.overview}>
        <div className={styles.column}>
          <TrafficPath />
          <ResourceUsageCard projectId={instance.id} />
        </div>
        <div className={styles.column}>
          <ContainersCard />
          <section className={styles.listCard} aria-labelledby="recent-deployments">
            <header><h2 id="recent-deployments">Deployments</h2>{entries.length > 0 && <Link to={path("deployments")}>See all</Link>}</header>
            <DeploymentList entries={entries.slice(0, RECENT)} loading={loading} compact />
          </section>
        </div>
      </div>
    </>
  );
}
