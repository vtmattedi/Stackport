import { useEffect, useMemo, useState } from "react";
import { useDiscardUnsavedChanges, useUnsavedChanges } from "../components/UnsavedChanges";
import { ArrowLeft, FolderDot, GitBranch, Loader, Plus, Save, Settings2, Trash2 } from "lucide-react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { api } from "../api/client";
import type { Credential, Instance, ProjectView } from "../api/types";
import { useConfirm } from "../components/ConfirmDialog";
import { GitHubTokenSelect } from "../components/GitHubTokenSelect";
import { ProjectOrganizationFields } from "../components/ProjectClassificationFields";
import { ProjectOrganizationMeta } from "../components/ProjectOrganizationMeta";
import { SectionPicker } from "../components/SectionPicker";
import { TimeAgo } from "../components/TimeAgo";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Field } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { Hint } from "../components/ui/text";
import { useSystemActions, useSystemSelector } from "../context/SystemContext";
import { useLocalTelemetry } from "../hooks/useLocalTelemetry";
import { classificationDraft, organizationPatch } from "../lib/projectClassification";
import { projectStatusLabel } from "../lib/projectStatus";
import { notify } from "../lib/notify";
import styles from "./ProjectDetails.module.scss";
import { CreateInstanceForm } from "./project/CreateInstanceForm";
import { GithubAuthCard } from "./project/GithubAuthCard";
import { HardeningCard } from "./project/HardeningCard";
import { PolicyCard } from "./project/PolicyCard";

const TABS = [
  { id: "instances", label: "Instances" },
  { id: "settings", label: "Settings" },
] as const;
type Tab = (typeof TABS)[number]["id"];

/** A project and its instances. Runtime work (deploys, domains, logs) happens on each instance's own page. */
export default function ProjectPage() {
  const { id, tab: tabParam } = useParams();
  const projectId = Number(id);
  const projects = useSystemSelector((snap) => snap.projects);
  const project = useMemo(() => projects?.find((item) => item.id === projectId) ?? null, [projects, projectId]);
  const tab: Tab = TABS.some((item) => item.id === tabParam) ? (tabParam as Tab) : "instances";
  if (tabParam !== undefined && tabParam !== tab) return <Navigate to={`/projects/${projectId}/instances`} replace />;

  return (
    <main className="main">
      <header className={styles.pageTitle}>
        <h1 className={styles.titleName}><FolderDot size={20} /><span>{project?.name ?? "Project"}</span></h1>
        {project && <SectionPicker label="Project sections" sections={TABS.map(({ id: tabId, label }) => ({ label, href: `/projects/${project.id}/${tabId}` }))} />}
        <div className={styles.titleActions}>
          <Button asChild variant="outline" size="sm"><Link to="/projects"><ArrowLeft size={13} />Projects</Link></Button>
        </div>
      </header>
      {projects === null ? <div className="empty" style={{ padding: 48 }}><Loader size={22} className="spin" /></div>
        : !project ? <Alert variant="destructive"><AlertDescription>This project does not exist, or you do not have access to it.</AlertDescription></Alert>
          : <>
            <div className="mb-3"><ProjectOrganizationMeta group={project.groupName} classification={project.classification} /></div>
            {tab === "instances" && <InstancesTab project={project} />}
            {tab === "settings" && <ProjectSettings project={project} />}
          </>}
    </main>
  );
}

function InstancesTab({ project }: { project: ProjectView }) {
  const telemetry = useLocalTelemetry();
  const confirm = useConfirm();
  const { refreshProjects } = useSystemActions();
  const allInstances = useSystemSelector((snap) => snap.instances);
  const environments = useMemo(() => [...new Set((allInstances ?? []).flatMap((item) => item.classification?.environment ?? []))].sort(), [allInstances]);
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const instances = [...project.instances].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.instanceName.localeCompare(b.instanceName));
  const canAdd = project.sourceType === "github" && !!project.githubRepo && project.primaryInstanceId !== null;

  async function remove(instance: Instance) {
    const ok = await confirm({
      title: `Delete instance ${instance.instanceName}?`,
      description: "Permanently deletes this instance: it stops and removes its containers, checkout, routes, environment files, and history. The project and its other instances are not affected. This cannot be undone.",
      confirmLabel: "Delete instance",
      destructive: true,
      requireText: instance.instanceName,
    });
    if (!ok) return;
    setBusyId(instance.id);
    try {
      await api.deleteInstance(instance.id);
      notify.success(`${instance.instanceName} deleted.`);
      refreshProjects();
    } catch (err) {
      notify.error(err, `Failed to delete ${instance.instanceName}`);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <section className="card" aria-labelledby="instances-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="card-title" id="instances-heading"><GitBranch size={14} />Instances <span className="muted-text">{instances.length}</span></h2>
          {canAdd && !adding && <Button type="button" onClick={() => setAdding(true)}><Plus size={14} />New instance</Button>}
        </div>
        {!canAdd && <Hint>{project.sourceType === "upload" ? "Uploaded projects have one instance. Create a GitHub project to run more." : "Connect a GitHub repository in the project settings to add instances."}</Hint>}
        <ul className="grid gap-2 mt-3">
          {instances.map((instance) => {
            const status = telemetry.projects.get(instance.id)?.displayState ?? "unknown";
            const domain = instance.domains?.[0];
            return (
              <li key={instance.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border p-3">
                <div className="grid min-w-0 gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link className="font-semibold" to={`/instances/${instance.id}`}>{instance.instanceName}</Link>
                    {instance.isPrimary && <Badge variant="outline">Primary</Badge>}
                    {instance.classification?.environment && <Badge variant="outline">{instance.classification.environment}</Badge>}
                    {instance.paused && <Badge variant="outline">Paused</Badge>}
                    <span className="muted-text">{projectStatusLabel(status)}</span>
                  </div>
                  <div className="muted-text flex flex-wrap items-center gap-x-3 text-xs">
                    {instance.desiredBranch && <span className="mono">{instance.desiredBranch}</span>}
                    {instance.lastCommitSha && <span className="mono">{instance.lastCommitSha.slice(0, 7)}</span>}
                    {instance.lastCommitAt && <TimeAgo ts={instance.lastCommitAt} />}
                    {!instance.isPrimary && <span>{instance.envMode === "shared_primary" ? "Shares the primary's env files" : "Own env files"}</span>}
                    {domain
                      ? <a className="mono" href={`${domain.useSsl ? "https" : "http"}://${domain.domain}`} target="_blank" rel="noreferrer">{domain.domain}</a>
                      : <span>No URL</span>}
                  </div>
                </div>
                <div className="row-actions">
                  <Button asChild variant="outline" size="sm"><Link to={`/instances/${instance.id}`}>Manage</Link></Button>
                  {!instance.isPrimary && <Button type="button" variant="outline" size="sm" disabled={busyId === instance.id} onClick={() => void remove(instance)} aria-label={`Delete ${instance.instanceName}`}>
                    {busyId === instance.id ? <Loader size={13} className="spin" /> : <Trash2 size={13} />}
                  </Button>}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
      {adding && canAdd && <CreateInstanceForm project={project} environments={environments} onCancel={() => setAdding(false)} />}
    </>
  );
}

function ProjectSettings({ project }: { project: ProjectView }) {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { refreshProjects } = useSystemActions();
  const discardUnsaved = useDiscardUnsavedChanges();
  const allProjects = useSystemSelector((snap) => snap.projects);
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [name, setName] = useState(project.name);
  const [group, setGroup] = useState(project.groupName ?? "");
  const [labels, setLabels] = useState(() => classificationDraft(project.classification));
  const [repo, setRepo] = useState(project.githubRepo ?? "");
  const [tokenId, setTokenId] = useState<number | null>(project.githubCredentialId);
  const [saving, setSaving] = useState<"name" | "organization" | "source" | null>(null);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const github = project.sourceType === "github";

  useEffect(() => { if (github) void api.listCredentials().then(setCredentials).catch(() => undefined); }, [github]);

  const nameChanged = name.trim() !== "" && name.trim() !== project.name;
  const organization = organizationPatch(project, group, labels);
  const organizationChanged = Object.keys(organization).length > 0;
  const sourceChanged = github && (repo.trim() !== (project.githubRepo ?? "") || tokenId !== project.githubCredentialId);
  useUnsavedChanges(nameChanged || organizationChanged || sourceChanged);

  async function save(section: "name" | "organization" | "source", change: Parameters<typeof api.updateProject>[1]) {
    setSaving(section);
    setError("");
    try {
      await api.updateProject(project.id, change);
      refreshProjects();
      notify.success("Saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save these settings.");
    } finally {
      setSaving(null);
    }
  }

  async function remove() {
    const ok = await confirm({
      title: `Delete ${project.name} and all its instances?`,
      description: `Removes the project and ${project.instanceCount > 1 ? `its ${project.instanceCount} instances` : "its instance"}: settings, environment files, routes, and history leave Stackport. Stop the workloads first to take down the containers. The checkouts and volume data stay on this host.`,
      confirmLabel: "Delete project",
      destructive: true,
      requireText: project.name,
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await api.deleteProject(project.id);
      notify.success(`${project.name} deleted.`);
      discardUnsaved();
      navigate("/projects");
    } catch (err) {
      notify.error(err, `Failed to delete ${project.name}`);
      setDeleting(false);
    }
  }

  const form = (section: "name" | "organization" | "source", changed: boolean, label: string, onSave: () => void, children: React.ReactNode) => (
    <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); if (changed && saving === null) onSave(); }}>
      <fieldset disabled={saving === section} className="form-fields min-w-0">{children}</fieldset>
      <div className="form-actions">
        <Button type="submit" disabled={!changed || saving !== null}>{saving === section ? <Loader size={14} className="spin" /> : <Save size={14} />} Save {label}</Button>
        {changed && <Hint>Unsaved changes</Hint>}
      </div>
    </form>
  );

  return (
    <>
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      <section className="card" aria-labelledby="project-name-heading">
        <h2 className="card-title" id="project-name-heading"><Settings2 size={14} />Project</h2>
        {form("name", nameChanged, "name", () => void save("name", { name: name.trim() }),
          <Field label="Project name" htmlFor="project-name" hint="Only the display name changes. Deploy folders, containers and volumes keep the names they were created with.">
            <Input id="project-name" value={name} maxLength={100} onChange={(event) => setName(event.target.value)} />
          </Field>)}
        <Hint className="mt-3">Project #{project.id} · {project.instanceCount} {project.instanceCount === 1 ? "instance" : "instances"}</Hint>
      </section>

      <section className="card" aria-labelledby="project-organization-heading" id="project-organization">
        <h2 className="card-title" id="project-organization-heading"><FolderDot size={14} />Organization</h2>
        {form("organization", organizationChanged, "organization", () => void save("organization", organization),
          <div className="col-span-full">
            <ProjectOrganizationFields group={group} onGroupChange={setGroup} classification={labels} onClassificationChange={setLabels}
              projects={allProjects ?? []} disabled={saving === "organization"} hideEnvironment />
            <Hint className="mt-2">Environment is set on each instance.</Hint>
          </div>)}
      </section>

      {github && <section className="card" aria-labelledby="project-source-heading">
        <h2 className="card-title" id="project-source-heading"><GitBranch size={14} />Repository</h2>
        {form("source", sourceChanged, "repository", () => void save("source", { githubRepo: repo.trim() || null, githubCredentialId: tokenId }),
          <>
            <Field label="GitHub repository" htmlFor="project-repository" hint="Use owner/repo or a GitHub URL. Every instance deploys from it.">
              <Input id="project-repository" value={repo} onChange={(event) => setRepo(event.target.value)} />
            </Field>
            {project.githubAuthMode !== "app" && <Field label="GitHub token" htmlFor="project-github-token">
              <GitHubTokenSelect id="project-github-token" credentials={credentials} value={tokenId} autoSelectDefault={false} onValueChange={setTokenId} />
            </Field>}
          </>)}
      </section>}

      {github && <GithubAuthCard project={project} setProject={() => refreshProjects()} />}
      <section aria-label="Protections">
        <h2 className="mb-2 text-sm font-semibold">Protections</h2>
        <PolicyCard project={project} setProject={() => refreshProjects()} />
        <HardeningCard project={project} setProject={() => refreshProjects()} />
        <Hint>Both apply to every instance of the project.</Hint>
      </section>

      <section className={`card ${styles.dangerZone}`} aria-labelledby="project-danger-heading">
        <h2 id="project-danger-heading">Destructive actions</h2>
        <div className={styles.commandList}>
          <div className={styles.commandRow}>
            <Button type="button" variant="destructive" disabled={deleting} onClick={() => void remove()}>
              {deleting ? <Loader size={13} className="spin" /> : <Trash2 size={13} />} Delete project
            </Button>
            <p>Deletes the project with all its instances. The primary instance cannot be deleted on its own.</p>
          </div>
        </div>
      </section>
    </>
  );
}
