import { Link, useSearchParams } from "react-router-dom";
import { Button } from "../../components/ui/button";
import { Stack } from "../../components/ui/stack";
import { Hint } from "../../components/ui/text";
import { useSystemSelector } from "../../context/SystemContext";
import { projectTriggerLabel, sourceControlPath } from "../../lib/sourceControl";
import DeployTriggersSection from "./DeployTriggersSection";
import GithubSection from "./GithubSection";
import { GithubDeliveriesSection } from "./GithubDeliveriesSection";

const VIEWS = [
  { value: "connection", label: "Connection" },
  { value: "triggers", label: "Deploy triggers" },
  { value: "deliveries", label: "Deliveries" },
] as const;

export default function SourceControlSection() {
  const [params] = useSearchParams();
  const projects = useSystemSelector((snapshot) => snapshot.instances);
  const candidate = params.get("view");
  const view = VIEWS.find(({ value }) => value === candidate)?.value ?? "connection";
  const requestedProject = params.get("project") || undefined;
  const project = requestedProject ? projects?.find(({ id }) => String(id) === requestedProject) : undefined;

  return (
    <Stack gap={4}>
      <nav className="form-actions" aria-label="Source control views">
        {VIEWS.map(({ value, label }) => <Button key={value} asChild size="sm" variant={value === view ? "secondary" : "outline"}>
          <Link to={sourceControlPath(value, requestedProject)} aria-current={view === value ? "page" : undefined}>{label}</Link>
        </Button>)}
      </nav>
      {requestedProject && (
        <section className="card grid gap-3" aria-labelledby="source-project-heading">
          <h3 id="source-project-heading" className="card-title">{project?.name ?? "Instance scope"}</h3>
          {project ? <>
            <Hint className="wrap-anywhere">{project.githubRepo ?? "Uploaded source"} · {projectTriggerLabel(project)}{project.paused ? " · Project paused" : ""}</Hint>
            <div className="form-actions">
              <Button asChild variant="outline" size="sm"><Link to={"/instances/" + project.id + "/settings"}>Instance source settings</Link></Button>
              <Button asChild variant="outline" size="sm"><Link to={sourceControlPath(view)}>Clear instance scope</Link></Button>
            </div>
          </> : <Hint>{projects ? <>The instance is unavailable. <Link className="ext-link" to={sourceControlPath(view)}>Clear instance scope</Link></> : "Loading instance scope…"}</Hint>}
        </section>
      )}
      {view === "connection" ? <GithubSection /> :
        view === "triggers" ? <DeployTriggersSection /> :
        (!requestedProject || project) && <GithubDeliveriesSection project={project} />}
    </Stack>
  );
}
