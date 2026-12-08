import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Loader, ShieldCheck } from "lucide-react";
import { api } from "../../api/client";
import type { ComposePolicyResult, ProjectEnforcement } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { useConfirm } from "../../components/ConfirmDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Hint, Prose } from "../../components/ui/text";
import { queryKeys } from "../../lib/queryKeys";

const ENFORCEMENT_KEY = ["system", "project-enforcement"];
type Filter = "gaps" | "compose" | "volumes" | "hardening" | "all";
const FILTERS: { value: Filter; label: string; matches: (project: ProjectEnforcement) => boolean }[] = [
  { value: "gaps", label: "Any gap", matches: (p) => !p.composePolicyEnforced || !p.volumesManaged || !p.hardenedDefaults },
  { value: "compose", label: "Compose policy in warn-only mode", matches: (p) => !p.composePolicyEnforced },
  { value: "volumes", label: "Existing mounts", matches: (p) => !p.volumesManaged },
  { value: "hardening", label: "Hardened defaults off", matches: (p) => !p.hardenedDefaults },
  { value: "all", label: "All projects", matches: () => true },
];

function composeReview(preview: ComposePolicyResult | null) {
  if (!preview) return "Stackport could not read this project's Compose checks.";
  if (!preview.composeFile) return "The project has no Compose file selected.";
  const raw = preview.violations.length + " findings in the Compose file";
  const resolved = preview.resolved.checked ? preview.resolved.violations.length + " after resolution" : "resolution unavailable";
  return preview.composeFile + " · " + raw + " · " + resolved;
}

export default function EnforcementSection() {
  const confirm = useConfirm();
  const cache = useQueryClient();
  const inventory = useQuery({ queryKey: ENFORCEMENT_KEY, queryFn: api.getProjectEnforcement });
  const [filter, setFilter] = useState<Filter>("gaps");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null);
  const projects = inventory.data?.projects ?? [];
  const chosen = FILTERS.find(({ value }) => value === filter) ?? FILTERS[0];
  const visible = projects.filter(chosen.matches);

  async function enforce(project: ProjectEnforcement) {
    if (busyId !== null) return;
    setBusyId(project.id);
    setFeedback(null);
    try {
      const preview = await api.getProjectComposePolicy(project.id).catch(() => null);
      if (!(await confirm({
        title: "Enforce Compose policy for " + project.name + "?",
        description: "Future deployments will fail if the resolved Compose configuration violates policy or cannot be checked.",
        body: <Hint className="wrap-anywhere">{composeReview(preview)}</Hint>,
        confirmLabel: "Enforce policy",
      }))) return;
      const result = await api.setProjectComposePolicyEnforcement(project.id, true);
      cache.setQueryData<{ projects: ProjectEnforcement[] }>(ENFORCEMENT_KEY, (current) => ({ projects: (current?.projects ?? projects).map((item) => (
        item.id === project.id ? { ...item, composePolicyEnforced: result.composePolicyEnforced } : item
      )) }));
      void cache.invalidateQueries({ queryKey: queryKeys.project(project.id) });
      void cache.invalidateQueries({ queryKey: queryKeys.projects });
      setFeedback({ message: project.name + " will enforce the Compose policy on its next deployment." });
    } catch (error) {
      setFeedback({ error: true, message: error instanceof Error ? error.message : "Could not enforce the Compose policy." });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="card grid gap-3" aria-labelledby="project-compliance-heading">
      <h3 className="card-title" id="project-compliance-heading"><ShieldCheck size={14} />Project compliance</h3>
      <Prose>Review protections on existing projects. Enabling enforcement or hardened defaults takes effect on the next deploy.</Prose>
      <Hint>Projects with existing mounts keep using them. Managed volumes are set up for new projects.</Hint>
      {inventory.error && <Hint role="alert">{inventory.error.message}</Hint>}
      {feedback?.error ? <Alert variant="destructive"><AlertDescription>{feedback.message}</AlertDescription></Alert> :
        feedback && <Hint role="status">{feedback.message}</Hint>}
      {inventory.isLoading ? <Hint role="status">Loading project protections…</Hint> : inventory.data && <>
        <div className="form-fields">
          <Field label="Show projects" htmlFor="project-compliance-filter">
            <AppSelect id="project-compliance-filter" value={filter} onValueChange={(value) => setFilter(value as Filter)}
              options={FILTERS.map(({ value, label, matches }) => ({ value, label: label + " (" + projects.filter(matches).length + ")" }))} />
          </Field>
          <div className="form-actions self-end"><Button type="button" variant="outline" size="sm"
            disabled={inventory.isFetching || busyId !== null} onClick={() => void inventory.refetch()}>Refresh projects</Button></div>
        </div>
        {visible.length === 0 ? <Hint>{projects.length === 0 ? "No projects yet." : filter === "gaps" ? "Every project has all three protections." : "No project matches this filter."}</Hint> :
          <ul className="grid gap-2">{visible.map((project) => (
            <li className="grid gap-2 rounded border border-border p-3 wrap-anywhere" key={project.id}>
              <strong className="text-sm">{project.name}</strong>
              <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 text-sm sm:grid-cols-3">
                <div><dt className="text-[var(--dim)]">Compose policy</dt><dd>{project.composePolicyEnforced ? "Enforced" : "Warn only"}</dd></div>
                <div><dt className="text-[var(--dim)]">Volumes</dt><dd>{project.volumesManaged ? "Managed" : "Existing mounts"}</dd></div>
                <div><dt className="text-[var(--dim)]">Hardened defaults</dt><dd>{project.hardenedDefaults ? "On" : "Off"}</dd></div>
              </dl>
              <div className="form-actions">
                <Button asChild size="sm" variant="outline">
                  <Link to={"/projects/" + project.id + "/settings#project-protections"} aria-label={"Open protections for " + project.name}>Project protections</Link>
                </Button>
                {!project.composePolicyEnforced && <Button type="button" size="sm" disabled={busyId !== null}
                  aria-label={"Review policy for " + project.name} onClick={() => void enforce(project)}>
                  {busyId === project.id && <Loader size={13} className="spin" />} Review enforcement
                </Button>}
              </div>
            </li>
          ))}</ul>}
      </>}
    </section>
  );
}
