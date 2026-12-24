import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, Loader, RefreshCw } from "lucide-react";
import { api } from "../../../api/client";
import type { Instance } from "../../../api/types";
import { ActionSelect } from "../../../components/AppSelect";
import { ComposeFileDialog } from "../../../components/ComposeFileDialog";
import { DeployTriggerControl } from "../../../components/DeployTriggerControl";
import { GitHubTokenSelect } from "../../../components/GitHubTokenSelect";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Hint } from "../../../components/ui/text";
import { queryKeys } from "../../../lib/queryKeys";
import { useProjectPage } from "../ProjectContext";
import { useCredentials } from "../useProjectData";
import { useSettingsDraft, useStoreProject } from "./drafts";
import { GithubAccess } from "./GithubAccess";
import { GithubDeployOnField } from "./GithubDeployOnField";
import { SettingsCard, SettingsSection } from "./parts";
import styles from "./Settings.module.scss";

export function SourceSection() {
  const { project, instance, setInstance } = useProjectPage();
  const store = useStoreProject();
  const github = project.sourceType === "github";
  const [credentials] = useCredentials();
  const [repo, setRepo] = useState<string>();
  const [tokenId, setTokenId] = useState<number | null>();
  const [branch, setBranch] = useState<string | null>();
  const [composeFile, setComposeFile] = useState<string>();
  const [viewing, setViewing] = useState(false);

  const branches = useQuery({ queryKey: [...queryKeys.project(instance.id), "branches"], queryFn: () => api.getProjectBranches(instance.id), enabled: github && !!project.githubRepo, retry: false });
  const [refreshing, setRefreshing] = useState(false);
  async function refreshBranches() {
    setRefreshing(true);
    try { await api.getProjectBranches(instance.id, true); } catch { /* the reload below reports it */ }
    await branches.refetch();
    setRefreshing(false);
  }

  const repoValue = repo ?? project.githubRepo ?? "";
  const tokenValue = tokenId === undefined ? project.githubCredentialId : tokenId;
  const branchValue = branch === undefined ? instance.desiredBranch : branch;
  const composeValue = composeFile ?? instance.composeFile ?? "";
  const repoChanged = github && (repoValue.trim() !== (project.githubRepo ?? "") || tokenValue !== project.githubCredentialId);
  const branchChanged = github && branchValue !== instance.desiredBranch;
  const composeChanged = !!composeValue && composeValue !== instance.composeFile;

  const discard = () => { setRepo(undefined); setTokenId(undefined); setBranch(undefined); setComposeFile(undefined); };
  useSettingsDraft("source", {
    changed: repoChanged || branchChanged || composeChanged,
    // The repository first: the branch and the Compose file are looked up in it.
    save: async () => {
      if (repoChanged) {
        store(await api.updateProject(project.id, { githubRepo: repoValue.trim() || null, githubCredentialId: tokenValue }));
        setRepo(undefined);
        setTokenId(undefined);
      }
      let next: Instance | null = null;
      if (branchChanged) next = await api.updateInstance(instance.id, { desiredBranch: branchValue });
      if (composeChanged) next = await api.setProjectComposeFile(instance.id, composeValue);
      if (next) setInstance(next);
      setBranch(undefined);
      setComposeFile(undefined);
    },
    discard,
  });

  const names = [...new Set([...(branches.data?.branches ?? instance.branches ?? []).map((item) => item.name), ...(branchValue ? [branchValue] : [])])];
  const files = [...new Set([...instance.availableComposeFiles, ...(instance.composeFile ? [instance.composeFile] : [])])];
  const branchError = branches.error?.message;

  return (
    <SettingsSection id="source" title="Source and trigger" description={github ? undefined : "The files were uploaded. Deploy has a choice to replace them."}>
      {github && <SettingsCard scope="project">
        <div className={styles.fields}>
          <Field label="Repository" htmlFor="project-repository" hint="owner/name, or its GitHub address.">
            <Input id="project-repository" className="font-mono" value={repoValue} onChange={(event) => setRepo(event.target.value)} />
          </Field>
          {project.githubAuthMode !== "app" && <Field label="Token" htmlFor="project-github-token">
            <GitHubTokenSelect id="project-github-token" credentials={credentials} value={tokenValue} autoSelectDefault={false} onValueChange={setTokenId} />
          </Field>}
        </div>
        <GithubAccess />
      </SettingsCard>}
      <SettingsCard scope="instance">
        <div className={styles.fields}>
          {github && <Field label="Branch" htmlFor="project-auto-branch" error={branchError} hint="Deploys, by hand or automatic, take the newest commit on it.">
            <ActionSelect id="project-auto-branch" value={branchValue ?? ""} onValueChange={(value) => setBranch(value || null)}
              options={[...(branchValue ? [] : [{ value: "", label: "No branch" }]), ...names.map((name) => ({ value: name, label: name }))]}
              action={<Button type="button" variant="outline" size="icon" onClick={() => void refreshBranches()} disabled={refreshing || !project.githubRepo} title="Read the branches again" aria-label="Read the branches again">
                {refreshing ? <Loader size={14} className="spin" /> : <RefreshCw size={14} />}
              </Button>} />
          </Field>}
          {files.length > 0 ? <Field label="Compose file" htmlFor="project-compose-file">
            <ActionSelect id="project-compose-file" value={composeValue} onValueChange={setComposeFile} options={files.map((file) => ({ value: file, label: file }))}
              action={<Button type="button" variant="outline" size="icon" disabled={!instance.composeFile} onClick={() => setViewing(true)} title="Read the file" aria-label="Read the Compose file"><FileText size={14} /></Button>} />
          </Field> : <Field label="Compose file"><Hint>It can be chosen after the first {github ? "deploy" : "upload"}.</Hint></Field>}
        </div>
        {github && (project.githubAuthMode === "app"
          ? <GithubDeployOnField instance={instance} setInstance={setInstance} />
          : <Field label="Deploy by itself when the branch changes"><DeployTriggerControl project={instance} onChange={setInstance} /></Field>)}
      </SettingsCard>
      {viewing && <ComposeFileDialog projectId={instance.id} projectName={instance.name} onClose={() => setViewing(false)} />}
    </SettingsSection>
  );
}
