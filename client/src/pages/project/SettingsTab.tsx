import { useState, type ReactNode } from "react";
import { useUnsavedChanges } from "../../components/UnsavedChanges";
import { FileText, FolderDot, GitBranch, HeartPulse, KeyRound, Loader, Network, RefreshCw, Save, ShieldAlert } from "lucide-react";
import { Link } from "react-router-dom";
import { ActionSelect, AppSelect } from "../../components/AppSelect";
import { ComposeFileDialog } from "../../components/ComposeFileDialog";
import { DeployTriggerControl } from "../../components/DeployTriggerControl";
import { ExpandableCard } from "../../components/ExpandableCard";
import { NumberInput } from "../../components/NumberInput";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { CheckRow, Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { Hint } from "../../components/ui/text";
import { api } from "../../api/client";
import type { GitHubBranch, Instance, ProjectDomain } from "../../api/types";
import { useSystemActions, useSystemSelector } from "../../context/SystemContext";
import { GithubDeployOnField } from "./GithubDeployOnField";
import { formatShortDateTime } from "../../lib/format";
import styles from "../ProjectDetails.module.scss";
import { DetailRow } from "./shared";
import { IsolationCard } from "./IsolationCard";
import { NetworkGroupCard } from "./NetworkGroupCard";
import { MoveCard } from "./MoveCard";

const INTERVALS = [
  { label: "Off", value: "0" },
  { label: "30 s", value: "30" },
  { label: "1 min", value: "60" },
  { label: "5 min", value: "300" },
  { label: "15 min", value: "900" },
  { label: "30 min", value: "1800" },
  { label: "1 hr", value: "3600" },
];

type Section = "source" | "health" | "proxy" | "name";
type Feedback = { error: boolean; message: string };

function ConfigForm({ section, label, changed, saving, feedback, save, children }: {
  section: Section;
  label: string;
  changed: boolean;
  saving: Section | null;
  feedback?: Feedback;
  save: () => Promise<void>;
  children: ReactNode;
}) {
  return (
    <form className="grid gap-3" onSubmit={(event) => {
      event.preventDefault();
      if (changed && saving === null) void save();
    }}>
      <fieldset disabled={saving === section} className="form-fields min-w-0">
        <legend className="sr-only">{label}</legend>
        {children}
      </fieldset>
      <div className="form-actions">
        <Button type="submit" disabled={!changed || saving !== null}>
          {saving === section ? <Loader size={14} className="spin" /> : <Save size={14} />} Save {label.toLowerCase()}
        </Button>
        {changed && <Hint>Unsaved changes</Hint>}
      </div>
      {feedback && (!changed || feedback.error) && (feedback.error
        ? <Alert variant="destructive"><AlertDescription>{feedback.message}</AlertDescription></Alert>
        : <p role="status" className="text-sm text-[var(--success)]">{feedback.message}</p>)}
    </form>
  );
}

/** Each form stores only the fields being edited so server updates to other sections stay visible. */
export function SettingsTab({ project, setProject, domains, branches, loadingBranches, branchError, loadBranches, hidden }: {
  project: Instance;
  setProject: (next: Instance) => void;
  domains: ProjectDomain[];
  branches: GitHubBranch[];
  loadingBranches: boolean;
  branchError: string;
  loadBranches: (refresh?: boolean) => Promise<void>;
  hidden: boolean;
}) {
  const { refreshProjects } = useSystemActions();
  const projectView = useSystemSelector((snap) => snap.projects?.find((item) => item.id === project.projectId) ?? null);
  const allInstances = useSystemSelector((snap) => snap.instances);
  const environments = [...new Set((allInstances ?? []).flatMap((item) => item.classification?.environment ?? []))].sort();
  const [source, setSource] = useState<Partial<Pick<Instance, "desiredBranch" | "composeFile">>>({});
  const [health, setHealth] = useState<Partial<Pick<Instance, "healthCheckEndpoint" | "healthCheckDomainId" | "healthCheckIntervalS" | "deployHealthGraceS" | "autoRollbackUnhealthy">>>({});
  const [proxy, setProxy] = useState<Partial<Pick<Instance, "nginxExtraConfig" | "nginxExtraBlocks">>>({});
  const [name, setName] = useState<string | undefined>();
  const [environment, setEnvironment] = useState<string | undefined>();
  const [composeFileDialogOpen, setComposeFileDialogOpen] = useState(false);
  const [saving, setSaving] = useState<Section | null>(null);
  const [feedback, setFeedback] = useState<Partial<Record<Section, Feedback>>>({});

  const github = project.sourceType === "github";
  const sourceValues = { ...project, ...source };
  const healthValues = { ...project, ...health };
  const proxyValues = { ...project, ...proxy };
  const nameValue = name ?? project.instanceName;
  const environmentValue = environment ?? project.classification?.environment ?? "";
  const nameChanged = (nameValue.trim() !== project.instanceName && nameValue.trim() !== "") ||
    environmentValue.trim() !== (project.classification?.environment ?? "");
  const composeFile = sourceValues.composeFile ?? "";
  const composeFiles = [...new Set([...project.availableComposeFiles, ...(project.composeFile ? [project.composeFile] : [])])];
  const deployBranches = [...new Set([...branches.map(({ name }) => name), ...(sourceValues.desiredBranch ? [sourceValues.desiredBranch] : [])])];

  const sourceChanged = sourceValues.composeFile !== project.composeFile || (github && sourceValues.desiredBranch !== project.desiredBranch);
  const healthChanged = healthValues.healthCheckEndpoint !== project.healthCheckEndpoint ||
    healthValues.healthCheckDomainId !== project.healthCheckDomainId ||
    healthValues.healthCheckIntervalS !== project.healthCheckIntervalS ||
    healthValues.deployHealthGraceS !== project.deployHealthGraceS ||
    healthValues.autoRollbackUnhealthy !== project.autoRollbackUnhealthy;
  const proxyChanged = proxyValues.nginxExtraConfig !== project.nginxExtraConfig || proxyValues.nginxExtraBlocks !== project.nginxExtraBlocks;
  // The settings stay mounted while another tab of this instance is open.
  useUnsavedChanges(sourceChanged || healthChanged || proxyChanged || nameChanged, ({ pathname }) => `${pathname}/`.startsWith(`/instances/${project.id}/`));

  async function save(section: Section, update: () => Promise<Instance>) {
    setSaving(section);
    setFeedback((current) => ({ ...current, [section]: undefined }));
    try {
      const next = await update();
      setProject(next);
      refreshProjects();
      setFeedback((current) => ({ ...current, [section]: { error: false, message: "Saved." } }));
    } catch (error) {
      setFeedback((current) => ({ ...current, [section]: { error: true, message: error instanceof Error ? error.message : "Could not save these settings." } }));
    } finally {
      setSaving(null);
    }
  }

  function saveSource() {
    return save("source", async () => {
      const { composeFile, ...patch } = source;
      let next = project;
      if (github && Object.keys(patch).length > 0) {
        next = await api.updateInstance(project.id, patch);
        setProject(next);
        setSource(composeFile === undefined ? {} : { composeFile });
      }
      if (composeFile && composeFile !== next.composeFile) next = await api.setProjectComposeFile(project.id, composeFile);
      setSource({});
      return next;
    });
  }

  return (
    <div style={{ display: hidden ? "none" : "contents" }}>
      <ExpandableCard icon={<GitBranch size={14} />} title="Source and deployment" storageKey="project.source" defaultOpen>
        <ConfigForm section="source" label="source settings" changed={sourceChanged} saving={saving} feedback={feedback.source} save={saveSource}>
          {github && <>
            <div className="col-span-full">
              <DetailRow label="Repository" value={<span className="mono wrap-anywhere">{project.githubRepo ?? "Not set"}</span>} />
              <Hint>The repository and its access belong to the project and are shared by every instance. Change them in <Link className="ext-link" to={`/projects/${project.projectId}/settings`}>project settings</Link>.</Hint>
            </div>
            <Field label="Branch" htmlFor="project-auto-branch" error={branchError} hint="Deploys of this instance, manual and automatic, follow this branch. It can be changed at any time; other instances may follow the same branch.">
              <ActionSelect id="project-auto-branch" value={sourceValues.desiredBranch ?? ""} disabled={saving === "source"}
                onValueChange={(value) => setSource((current) => ({ ...current, desiredBranch: value || null }))}
                options={[...(sourceValues.desiredBranch ? [] : [{ value: "", label: "No branch" }]), ...deployBranches.map((name) => ({ value: name, label: name }))]}
                action={<Button type="button" variant="outline" size="icon-sm" onClick={() => void loadBranches()} disabled={loadingBranches || !project.githubRepo}
                  title="Refresh branches for the saved repository" aria-label="Refresh saved repository branches">
                  {loadingBranches ? <Loader size={13} className="spin" /> : <RefreshCw size={13} />}
                </Button>} />
            </Field>
          </>}
          {composeFiles.length > 0 && <Field label="Compose file" htmlFor="project-compose-file">
            <ActionSelect id="project-compose-file" value={composeFile} disabled={saving === "source"}
              onValueChange={(value) => setSource((current) => ({ ...current, composeFile: value }))}
              options={composeFiles.map((file) => ({ value: file, label: file }))}
              action={<Button type="button" variant="outline" size="icon-sm" disabled={!project.composeFile} onClick={() => setComposeFileDialogOpen(true)} aria-label="View saved Compose file">
                <FileText size={13} />
              </Button>} />
          </Field>}
          {!github && composeFiles.length === 0 && <Hint>Add the Compose file from the source and build options on the project page.</Hint>}
        </ConfigForm>
        {github && <div className="mt-4 grid gap-3 border-t border-border pt-3">
          {project.githubAuthMode !== "app" && <DetailRow label="Deploy trigger" value={<DeployTriggerControl project={project} onChange={setProject} />} />}
          <GithubDeployOnField instance={project} setInstance={setProject} />
        </div>}
      </ExpandableCard>

      <ExpandableCard icon={<HeartPulse size={14} />} title="Deployment health checks" storageKey="project.deploy-health">
        <ConfigForm section="health" label="health checks" changed={healthChanged} saving={saving} feedback={feedback.health}
          save={() => save("health", async () => {
            const updated = await api.updateInstance(project.id, health);
            setHealth({});
            return updated;
          })}>
          <Field label="Domain" htmlFor="project-health-domain" hint={domains.length === 0 ? "Add a hostname to choose its health check target." : undefined}>
            <AppSelect id="project-health-domain" value={healthValues.healthCheckDomainId === null ? "" : String(healthValues.healthCheckDomainId)}
              disabled={domains.length === 0 || saving === "health"}
              onValueChange={(value) => setHealth((current) => ({ ...current, healthCheckDomainId: value ? Number(value) : null }))}
              options={[{ value: "", label: "Default hostname" }, ...domains.map((domain) => ({
                value: String(domain.id), label: domain.useSsl ? domain.domain : `${domain.domain} (HTTP)`,
              }))]} />
          </Field>
          <Field label="Path" htmlFor="project-health-path" hint="Leave blank to finish after the containers start.">
            <Input id="project-health-path" placeholder="/health" value={healthValues.healthCheckEndpoint ?? ""}
              onChange={(event) => setHealth((current) => ({ ...current, healthCheckEndpoint: event.target.value || null }))} />
          </Field>
          <Field label="Check interval" htmlFor="project-health-interval">
            <AppSelect id="project-health-interval" options={INTERVALS} value={String(healthValues.healthCheckIntervalS)} disabled={saving === "health"}
              onValueChange={(value) => setHealth((current) => ({ ...current, healthCheckIntervalS: Number(value) }))} />
          </Field>
          <Field label="Time to pass after deploy" htmlFor="project-health-grace">
            <NumberInput id="project-health-grace" min={5} max={600} suffix="s" value={healthValues.deployHealthGraceS}
              onValueChange={(value) => setHealth((current) => ({ ...current, deployHealthGraceS: value ?? 60 }))} />
          </Field>
          <CheckRow className="col-span-full" title="Roll back if unhealthy" hint="Restore the previous revision if the health check fails during deployment."
            control={<Switch checked={healthValues.autoRollbackUnhealthy} disabled={saving === "health"}
              onCheckedChange={(value) => setHealth((current) => ({ ...current, autoRollbackUnhealthy: value }))} />} />
        </ConfigForm>
      </ExpandableCard>

      <section aria-label="Environment" className="card">
        <div className="card-title"><KeyRound size={14} />Environment</div>
        <div className="form-actions"><Button variant="outline" asChild>
          <Link to={`/instances/${project.id}/environment`}>{project.envMode === "shared_primary" ? "Review shared environment" : "Open environment files"}</Link>
        </Button></div>
      </section>

      <section aria-label="Networking">
        <h2 className="mb-2 text-sm font-semibold">Networking</h2>
        <ExpandableCard icon={<Network size={14} />} title="Advanced proxy configuration" storageKey="project.proxy">
          <ConfigForm section="proxy" label="proxy settings" changed={proxyChanged} saving={saving} feedback={feedback.proxy}
            save={() => save("proxy", async () => {
              const updated = await api.updateInstance(project.id, {
                ...(proxy.nginxExtraConfig !== undefined ? { nginxExtraConfig: proxy.nginxExtraConfig?.trim() || null } : {}),
                ...(proxy.nginxExtraBlocks !== undefined ? { nginxExtraBlocks: proxy.nginxExtraBlocks?.trim() || null } : {}),
              });
              setProxy({});
              return updated;
            })}>
            <Field className="col-span-full" label="Extra Nginx directives" htmlFor="project-proxy-location" hint="Appended inside the project’s proxy location.">
              <Textarea id="project-proxy-location" className="font-mono text-xs" rows={4} value={proxyValues.nginxExtraConfig ?? ""}
                onChange={(event) => setProxy((current) => ({ ...current, nginxExtraConfig: event.target.value || null }))} />
            </Field>
            <Field className="col-span-full" label="Extra Nginx blocks" htmlFor="project-proxy-blocks" hint="Appended to the HTTPS server block. Use {{PORT}} for the project’s internal port.">
              <Textarea id="project-proxy-blocks" className="font-mono text-xs" rows={6} value={proxyValues.nginxExtraBlocks ?? ""}
                onChange={(event) => setProxy((current) => ({ ...current, nginxExtraBlocks: event.target.value || null }))} />
            </Field>
          </ConfigForm>
        </ExpandableCard>
        <IsolationCard project={project} setProject={setProject} />
        <NetworkGroupCard project={project} />
      </section>
      <section aria-label="Project settings" className="card">
        <div className="card-title"><ShieldAlert size={14} />Project settings</div>
        <Hint>
          Name, group, purpose, tags, the repository and its access, Compose policy and hardened defaults belong to the project and apply to every instance.
          {project.volumesManaged ? " This instance uses Stackport-managed volumes." : " This instance uses existing volume mounts."}
        </Hint>
        <div className="form-actions"><Button variant="outline" asChild><Link to={`/projects/${project.projectId}/settings`}>Open project settings</Link></Button></div>
      </section>

      <ExpandableCard icon={<FolderDot size={14} />} title="Instance details" storageKey="project.metadata" summary={<span className="mono">#{project.id}</span>}>
        <div className="mt-4">
          <ConfigForm section="name" label="instance details" changed={nameChanged} saving={saving} feedback={feedback.name}
            save={() => save("name", async () => {
              const patch: { name?: string; environment?: string | null } = {};
              if (nameValue.trim() !== project.instanceName) patch.name = nameValue.trim();
              if (environmentValue.trim() !== (project.classification?.environment ?? "")) patch.environment = environmentValue.trim() || null;
              const updated = await api.updateInstance(project.id, patch);
              setName(undefined);
              setEnvironment(undefined);
              return updated;
            })}>
            <Field label="Instance name" htmlFor="instance-name"
              hint="Unique within the project. Only the display name changes: the deploy folder, containers and volumes keep the names they were created with.">
              <Input id="instance-name" value={nameValue} maxLength={100} onChange={(event) => setName(event.target.value)} />
            </Field>
            <Field label="Environment" htmlFor="instance-environment" hint="A label such as production or staging. Each instance has its own.">
              <Input id="instance-environment" list="instance-environment-options" value={environmentValue} maxLength={40} onChange={(event) => setEnvironment(event.target.value)} />
              <datalist id="instance-environment-options">{environments.map((value) => <option key={value} value={value} />)}</datalist>
            </Field>
          </ConfigForm>
        </div>
        <div className={styles.detailGrid + " mt-4"}>
          <DetailRow label="Project" value={<Link className="ext-link" to={`/projects/${project.projectId}/instances`}>{project.projectName}</Link>} />
          <DetailRow label="Role" value={project.isPrimary ? "Primary (permanent)" : "Secondary"} />
          {!project.isPrimary && <DetailRow label="Environment files" value={project.envMode === "shared_primary" ? "Shared with the primary (read-only)" : "Independent"} />}
          <DetailRow label="Instance ID" value={<span className="mono">{project.id}</span>} />
          {project.deployFolder && <DetailRow label="Deploy folder" value={<span className="mono wrap-anywhere">{project.deployFolder}</span>} />}
          <DetailRow label="Created" value={<span className="mono">{formatShortDateTime(project.createdAt)}</span>} />
          <DetailRow label="Updated" value={<span className="mono">{formatShortDateTime(project.updatedAt)}</span>} />
        </div>
      </ExpandableCard>
      {project.isPrimary && (projectView?.instanceCount ?? 1) <= 1
        ? <MoveCard project={project} currentHostname={domains[0]?.domain ?? null} />
        : project.isPrimary && <Hint>Moving to another server is only available for projects with a single instance. Use a full backup for projects with several.</Hint>}

      {composeFileDialogOpen && (
        <ComposeFileDialog projectId={project.id} projectName={project.name} onClose={() => setComposeFileDialogOpen(false)} />
      )}
    </div>
  );
}
