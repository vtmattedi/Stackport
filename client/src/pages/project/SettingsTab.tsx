import { useEffect, useRef, useState, type ReactNode } from "react";
import { FileText, FolderDot, GitBranch, HeartPulse, KeyRound, Loader, Network, RefreshCw, Save } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { ActionSelect, AppSelect } from "../../components/AppSelect";
import { ComposeFileDialog } from "../../components/ComposeFileDialog";
import { DeployTriggerControl } from "../../components/DeployTriggerControl";
import { ExpandableCard } from "../../components/ExpandableCard";
import { GitHubTokenSelect } from "../../components/GitHubTokenSelect";
import { NumberInput } from "../../components/NumberInput";
import { ProjectOrganizationFields } from "../../components/ProjectClassificationFields";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { CheckRow, Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { Hint } from "../../components/ui/text";
import { api } from "../../api/client";
import type { Credential, GitHubBranch, Project, ProjectDomain } from "../../api/types";
import { useSystemActions, useSystemSelector } from "../../context/SystemContext";
import { formatShortDateTime } from "../../lib/format";
import { classificationDraft, organizationPatch } from "../../lib/projectClassification";
import styles from "../ProjectDetails.module.scss";
import { DetailRow } from "./shared";
import { HardeningCard } from "./HardeningCard";
import { PolicyCard } from "./PolicyCard";
import { IsolationCard } from "./IsolationCard";
import { GithubAuthCard } from "./GithubAuthCard";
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

type Section = "source" | "health" | "proxy" | "metadata" | "name";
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
export function SettingsTab({ project, setProject, domains, credentials, branches, loadingBranches, branchError, loadBranches, hidden }: {
  project: Project;
  setProject: (next: Project) => void;
  domains: ProjectDomain[];
  credentials: Credential[];
  branches: GitHubBranch[];
  loadingBranches: boolean;
  branchError: string;
  loadBranches: (refresh?: boolean) => Promise<void>;
  hidden: boolean;
}) {
  const { refreshProjects } = useSystemActions();
  const allProjects = useSystemSelector((snap) => snap.projects);
  const [source, setSource] = useState<Partial<Pick<Project, "githubRepo" | "githubCredentialId" | "autoDeployBranch" | "composeFile">>>({});
  const [health, setHealth] = useState<Partial<Pick<Project, "healthCheckEndpoint" | "healthCheckDomainId" | "healthCheckIntervalS" | "deployHealthGraceS" | "autoRollbackUnhealthy">>>({});
  const [proxy, setProxy] = useState<Partial<Pick<Project, "nginxExtraConfig" | "nginxExtraBlocks">>>({});
  const [name, setName] = useState<string | undefined>();
  const [group, setGroup] = useState<string | undefined>();
  const [classification, setClassification] = useState<ReturnType<typeof classificationDraft>>();
  const [composeFileDialogOpen, setComposeFileDialogOpen] = useState(false);
  const [saving, setSaving] = useState<Section | null>(null);
  const [feedback, setFeedback] = useState<Partial<Record<Section, Feedback>>>({});
  const { hash } = useLocation();
  const protections = useRef<HTMLElement>(null);
  const organization = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!hidden && hash === "#project-protections") protections.current?.focus();
    if (!hidden && hash === "#project-organization") organization.current?.focus();
  }, [hidden, hash]);

  const branch = project.branchParentId != null;
  const github = project.sourceType === "github";
  const sourceValues = { ...project, ...source };
  const healthValues = { ...project, ...health };
  const proxyValues = { ...project, ...proxy };
  const nameValue = name ?? project.name;
  const nameChanged = nameValue.trim() !== project.name && nameValue.trim() !== "";
  const groupValue = group ?? project.groupName ?? "";
  const labels = classification ?? classificationDraft(project.classification);
  const composeFile = sourceValues.composeFile ?? "";
  const composeFiles = [...new Set([...project.availableComposeFiles, ...(project.composeFile ? [project.composeFile] : [])])];
  const deployBranches = [...new Set([...branches.map(({ name }) => name), ...(sourceValues.autoDeployBranch ? [sourceValues.autoDeployBranch] : [])])];

  const sourceChanged = sourceValues.composeFile !== project.composeFile || (!branch && github && (
    sourceValues.autoDeployBranch !== project.autoDeployBranch ||
    (sourceValues.githubRepo ?? "").trim() !== (project.githubRepo ?? "") || sourceValues.githubCredentialId !== project.githubCredentialId
  ));
  const healthChanged = healthValues.healthCheckEndpoint !== project.healthCheckEndpoint ||
    healthValues.healthCheckDomainId !== project.healthCheckDomainId ||
    healthValues.healthCheckIntervalS !== project.healthCheckIntervalS ||
    healthValues.deployHealthGraceS !== project.deployHealthGraceS ||
    healthValues.autoRollbackUnhealthy !== project.autoRollbackUnhealthy;
  const proxyChanged = proxyValues.nginxExtraConfig !== project.nginxExtraConfig || proxyValues.nginxExtraBlocks !== project.nginxExtraBlocks;
  const metadata = organizationPatch(project, groupValue, labels);
  const metadataChanged = Object.keys(metadata).length > 0;

  async function save(section: Section, update: () => Promise<Project>) {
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
      if (!branch && github && Object.keys(patch).length > 0) {
        next = await api.updateProject(project.id, {
          ...patch,
          ...(patch.githubRepo !== undefined ? { githubRepo: patch.githubRepo?.trim() || null } : {}),
        });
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
          {github && (branch ? <div className="col-span-full">
            <DetailRow label="Deployment branch" value={<span className="mono wrap-anywhere">{project.autoDeployBranch}</span>} />
            <Hint>Repository access comes from the <Link className="ext-link" to={`/projects/${project.branchParentId}/settings`}>primary deployment</Link>.</Hint>
          </div> : <>
            <Field label="GitHub repository" htmlFor="project-repository" hint="Use owner/repo or a GitHub URL.">
              <Input id="project-repository" value={sourceValues.githubRepo ?? ""} onChange={(event) => setSource((current) => ({ ...current, githubRepo: event.target.value || null }))} />
            </Field>
            {project.githubAuthMode !== "app" && <Field label="GitHub token" htmlFor="project-github-token">
              <GitHubTokenSelect id="project-github-token" credentials={credentials} value={sourceValues.githubCredentialId}
                autoSelectDefault={false} disabled={saving === "source"} onValueChange={(githubCredentialId) => setSource((current) => ({ ...current, githubCredentialId }))} />
            </Field>}
            <Field label="Auto-deploy branch" htmlFor="project-auto-branch" error={branchError} hint="Automatic deploy triggers use this branch.">
              <ActionSelect id="project-auto-branch" value={sourceValues.autoDeployBranch ?? ""} disabled={saving === "source"}
                onValueChange={(value) => setSource((current) => ({ ...current, autoDeployBranch: value || null }))}
                options={[{ value: "", label: "Off" }, ...deployBranches.map((name) => ({ value: name, label: name }))]}
                action={<Button type="button" variant="outline" size="icon-sm" onClick={() => void loadBranches()} disabled={loadingBranches || !project.githubRepo}
                  title="Refresh branches for the saved repository" aria-label="Refresh saved repository branches">
                  {loadingBranches ? <Loader size={13} className="spin" /> : <RefreshCw size={13} />}
                </Button>} />
            </Field>
          </>)}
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
        {github && project.githubAuthMode !== "app" && <div className="mt-4 border-t border-border pt-3">
          <DetailRow label="Deploy trigger" value={<DeployTriggerControl project={project} onChange={setProject} />} />
        </div>}
      </ExpandableCard>

      {!branch && github && <GithubAuthCard project={project} setProject={setProject} />}

      <ExpandableCard icon={<HeartPulse size={14} />} title="Deployment health checks" storageKey="project.deploy-health">
        <ConfigForm section="health" label="health checks" changed={healthChanged} saving={saving} feedback={feedback.health}
          save={() => save("health", async () => {
            const updated = await api.updateProject(project.id, health);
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
          <Link to={`/projects/${project.id}/environment`}>{project.branchShareEnv ? "Review inherited environment" : "Open environment files"}</Link>
        </Button></div>
      </section>

      <section aria-label="Networking">
        <h2 className="mb-2 text-sm font-semibold">Networking</h2>
        <ExpandableCard icon={<Network size={14} />} title="Advanced proxy configuration" storageKey="project.proxy">
          <ConfigForm section="proxy" label="proxy settings" changed={proxyChanged} saving={saving} feedback={feedback.proxy}
            save={() => save("proxy", async () => {
              const updated = await api.updateProject(project.id, {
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
      <section id="project-protections" ref={protections} tabIndex={-1} className="scroll-mt-12" aria-labelledby="project-protections-heading">
        <h2 className="mb-2 text-sm font-semibold" id="project-protections-heading">Protections</h2>
        <PolicyCard project={project} setProject={setProject} />
        <HardeningCard project={project} setProject={setProject} />
        <Hint>{project.volumesManaged ? "Uses Stackport-managed volumes." : "Uses existing volume mounts."}</Hint>
      </section>

      <section ref={organization} id="project-organization" tabIndex={-1} className="card scroll-mt-12" aria-labelledby="project-organization-heading">
        <h2 className="card-title" id="project-organization-heading"><FolderDot size={14} />Organization</h2>
        {branch ? <Hint>This branch inherits organization from the <Link className="ext-link" to={`/projects/${project.branchParentId}/settings#project-organization`}>primary deployment</Link>.</Hint> :
          <ConfigForm section="metadata" label="organization" changed={metadataChanged} saving={saving} feedback={feedback.metadata}
            save={() => save("metadata", async () => {
              const updated = await api.updateProject(project.id, metadata);
              setGroup(undefined);
              setClassification(undefined);
              return updated;
            })}>
            <div className="col-span-full">
              <ProjectOrganizationFields group={groupValue} onGroupChange={setGroup} classification={labels} onClassificationChange={setClassification}
                projects={allProjects ?? []} disabled={saving === "metadata"} />
            </div>
          </ConfigForm>}
      </section>
      <ExpandableCard icon={<FolderDot size={14} />} title="Project details" storageKey="project.metadata" summary={<span className="mono">#{project.id}</span>}>
        <div className="mt-4">
          <ConfigForm section="name" label="name" changed={nameChanged} saving={saving} feedback={feedback.name}
            save={() => save("name", async () => {
              const updated = await api.updateProject(project.id, { name: nameValue.trim() });
              setName(undefined);
              return updated;
            })}>
            <Field label="Project name" htmlFor="project-name"
              hint="Only the display name changes. The deploy folder, containers and volumes keep the names they were created with.">
              <Input id="project-name" value={nameValue} maxLength={100} onChange={(event) => setName(event.target.value)} />
            </Field>
          </ConfigForm>
        </div>
        <div className={styles.detailGrid + " mt-4"}>
          <DetailRow label="Project ID" value={<span className="mono">{project.id}</span>} />
          {project.deployFolder && <DetailRow label="Deploy folder" value={<span className="mono wrap-anywhere">{project.deployFolder}</span>} />}
          <DetailRow label="Created" value={<span className="mono">{formatShortDateTime(project.createdAt)}</span>} />
          <DetailRow label="Updated" value={<span className="mono">{formatShortDateTime(project.updatedAt)}</span>} />
        </div>
      </ExpandableCard>
      <MoveCard project={project} currentHostname={domains[0]?.domain ?? null} />

      {composeFileDialogOpen && (
        <ComposeFileDialog projectId={project.id} projectName={project.name} onClose={() => setComposeFileDialogOpen(false)} />
      )}
    </div>
  );
}
