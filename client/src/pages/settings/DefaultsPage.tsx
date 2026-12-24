import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { ComposePolicyResult, HardeningDefaults, ProjectEnforcement } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { NumberInput } from "../../components/NumberInput";
import { SaveBar } from "../../components/SaveBar";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Segmented } from "../../components/ui/segmented";
import { useUnsavedChanges } from "../../components/UnsavedChanges";
import { notify } from "../../lib/notify";
import { queryKeys } from "../../lib/queryKeys";
import settings from "../project/settings/Settings.module.scss";
import { Group } from "./parts";
import parts from "./parts.module.scss";

const DEFAULTS_KEY = ["system", "hardening-defaults"];
const ENFORCEMENT_KEY = ["system", "project-enforcement"];

export default function DefaultsPage() {
  return <div className={parts.page}><Limits /><Exceptions /></div>;
}

/** The memory and process limits a service gets when its Compose file sets none. */
function Limits() {
  const cache = useQueryClient();
  const query = useQuery({ queryKey: DEFAULTS_KEY, queryFn: api.getHardeningDefaults });
  const [draft, setDraft] = useState<HardeningDefaults | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const saved = query.data;
  const form = draft ?? saved;
  const changed = !!draft && !!saved && (draft.pidsLimit !== saved.pidsLimit || draft.memoryMb !== saved.memoryMb);
  useUnsavedChanges(changed);

  async function save() {
    if (!draft) return;
    setSaving(true);
    setError("");
    try {
      cache.setQueryData(DEFAULTS_KEY, await api.updateHardeningDefaults(draft));
      setDraft(null);
      notify.success("Saved. Projects get the new limits when they are next deployed.");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "The limits were not saved."); }
    finally { setSaving(false); }
  }
  return (
    <Group id="limits" title="Limits for each container" description="Used when a project's Compose file sets none. 0 means no limit.">
      <div className={settings.card}>
        {!form ? <p>{query.error?.message ?? "Loading…"}</p> : <div className={settings.fields}>
          <Field label="Memory" htmlFor="default-memory"><NumberInput id="default-memory" min={0} max={16_777_216} suffix="MB" disabled={saving} value={form.memoryMb} onValueChange={(value) => setDraft({ ...form, memoryMb: value ?? 0 })} /></Field>
          <Field label="Processes" htmlFor="default-pids"><NumberInput id="default-pids" min={0} max={4_194_304} disabled={saving} value={form.pidsLimit} onValueChange={(value) => setDraft({ ...form, pidsLimit: value ?? 0 })} /></Field>
        </div>}
      </div>
      <SaveBar shown={changed} saving={saving} error={error || undefined} onSave={() => void save()} onDiscard={() => { setDraft(null); setError(""); }} />
    </Group>
  );
}

type Filter = "gaps" | "all";
const complete = (project: ProjectEnforcement) => project.composePolicyEnforced && project.volumesManaged && project.hardenedDefaults;
const missing = (project: ProjectEnforcement) => [
  !project.composePolicyEnforced && "Compose rules only warn",
  !project.hardenedDefaults && "no limits or container hardening",
  !project.volumesManaged && "uses its own mounts",
].filter((text): text is string => !!text);

function composeReview(preview: ComposePolicyResult | null) {
  if (!preview) return "The Compose file could not be checked right now.";
  if (!preview.composeFile) return "The project has no Compose file selected.";
  const found = preview.resolved.checked ? preview.resolved.violations.length : preview.violations.length;
  if (!preview.resolved.checked) return `${preview.composeFile} could not be resolved, so the next deploy would fail. ${found} problems were found in the file itself.`;
  return found === 0 ? `${preview.composeFile} follows the rules today.` : `${preview.composeFile} breaks the rules in ${found} ${found === 1 ? "place" : "places"}. The next deploy fails until that is fixed.`;
}

/** Projects from before a protection existed, or that opted out of one. New projects have all three. */
function Exceptions() {
  const confirm = useConfirm();
  const cache = useQueryClient();
  const query = useQuery({ queryKey: ENFORCEMENT_KEY, queryFn: api.getProjectEnforcement });
  const [filter, setFilter] = useState<Filter>("gaps");
  const [busy, setBusy] = useState<number | null>(null);
  const projects = query.data?.projects ?? [];
  const gaps = projects.filter((project) => !complete(project));
  const shown = filter === "gaps" ? gaps : projects;

  async function enforce(project: ProjectEnforcement) {
    setBusy(project.id);
    try {
      const preview = await api.getProjectComposePolicy(project.id).catch(() => null);
      if (!(await confirm({ title: `Enforce the Compose rules for ${project.name}?`, description: "From the next deploy on, a Compose file that breaks the rules stops the deploy instead of only warning.", body: <p className="text-sm wrap-anywhere">{composeReview(preview)}</p>, confirmLabel: "Enforce" }))) return;
      const { composePolicyEnforced } = await api.setProjectComposePolicyEnforcement(project.projectId, true);
      cache.setQueryData<{ projects: ProjectEnforcement[] }>(ENFORCEMENT_KEY, (current) => ({ projects: (current?.projects ?? projects).map((item) => item.projectId === project.projectId ? { ...item, composePolicyEnforced } : item) }));
      void cache.invalidateQueries({ queryKey: queryKeys.project(project.id) });
      void cache.invalidateQueries({ queryKey: queryKeys.projects });
      notify.success(`The rules are enforced for ${project.name}.`);
    } catch (error) { notify.error(error, "The rules were not enforced"); }
    finally { setBusy(null); }
  }
  return (
    <Group id="projects" views={["projects"]} title="Projects missing a protection" description="New projects start with all protections on. These do not have all of them."
      actions={projects.length > 0 && <Segmented<Filter> label="Which projects" value={filter} onChange={setFilter} options={[{ value: "gaps", label: "Missing one", count: gaps.length }, { value: "all", label: "All", count: projects.length }]} />}>
      <ul className={parts.list}>
        {!query.data ? <li className={parts.empty}>{query.error?.message ?? "Loading…"}</li> : shown.length === 0 && <li className={parts.empty}>{projects.length === 0 ? "No projects yet." : "Every project is fully protected."}</li>}
        {shown.map((project) => {
          const lacks = missing(project).join(", ");
          return (
            <li key={project.id} className={parts.row}>
              <span><Link to={`/instances/${project.id}/settings#protections`} aria-label={`Open the protections of ${project.name}`}>{project.name}</Link></span>
              <span>{lacks ? lacks.charAt(0).toUpperCase() + lacks.slice(1) : "Fully protected"}</span>
              <span className={parts.tools}>{!project.composePolicyEnforced && <Button type="button" variant="outline" size="sm" disabled={busy !== null} aria-label={`Enforce the Compose rules for ${project.name}`} onClick={() => void enforce(project)}>{busy === project.id && <Loader size={14} className="spin" />}Enforce rules</Button>}</span>
            </li>
          );
        })}
      </ul>
    </Group>
  );
}
