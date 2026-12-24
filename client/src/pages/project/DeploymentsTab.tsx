import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "../../components/ui/button";
import { projectTriggerLabel } from "../../lib/sourceControl";
import { DeploymentList } from "./DeploymentList";
import { useProjectPage } from "./ProjectContext";
import { useDeploymentHistory } from "./useProjectData";
import styles from "./ProjectPage.module.scss";

const PAGE = 20;

export default function DeploymentsTab() {
  const { instance, path } = useProjectPage();
  const { entries, loading } = useDeploymentHistory(instance.id);
  const [shown, setShown] = useState(PAGE);
  return (
    <>
      {instance.sourceType === "github" && instance.githubRepo && (
        <p className={styles.trigger}>
          <span>{projectTriggerLabel(instance)}{instance.paused ? ". Paused, so nothing deploys by itself" : ""}</span>
          <Link to={path("settings", "source")}>Change</Link>
        </p>
      )}
      <section className={styles.listCard} aria-label="Deployments">
        <DeploymentList entries={entries.slice(0, shown)} loading={loading} openFirstFailure />
      </section>
      {entries.length > shown && <div className={styles.showMore}><Button type="button" variant="outline" onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, entries.length - shown)} more</Button></div>}
    </>
  );
}
