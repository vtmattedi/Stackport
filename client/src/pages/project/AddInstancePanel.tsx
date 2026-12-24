import { useState } from "react";
import { Loader, RefreshCw } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { api } from "../../api/client";
import type { CreateInstanceInput, DeployTrigger, EnvMode, GitHubBranch, ProjectView } from "../../api/types";
import { ActionSelect, AppSelect } from "../../components/AppSelect";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { CheckRow, Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Panel } from "../../components/ui/panel";
import { Stack } from "../../components/ui/stack";
import { Hint } from "../../components/ui/text";
import { jsonEqual, useSystemActions, useSystemSelector } from "../../context/SystemContext";
import { projectPath } from "../../lib/projectRoutes";
import { notify } from "../../lib/notify";

const TRIGGERS: { value: DeployTrigger; label: string }[] = [
  { value: "poller", label: "A commit reaches the branch (Stackport checks)" },
  { value: "webhook", label: "A commit reaches the branch (GitHub tells Stackport)" },
  { value: "manual", label: "Someone presses Deploy" },
];

/** Adds a second copy of a project, on its own branch, and queues its first deploy. */
export function AddInstancePanel({ project, open, onClose }: { project: ProjectView; open: boolean; onClose: () => void }) {
  return open ? <AddInstance project={project} onClose={onClose} /> : null;
}

function AddInstance({ project, onClose }: { project: ProjectView; onClose: () => void }) {
  const environments = useSystemSelector((snap) => [...new Set((snap.instances ?? []).flatMap((item) => item.classification?.environment ?? []))].sort(), jsonEqual);
  const navigate = useNavigate();
  const { refreshProjects } = useSystemActions();
  const [branches, setBranches] = useState<GitHubBranch[]>(project.branches);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [branch, setBranch] = useState("");
  const [name, setName] = useState("");
  const [environment, setEnvironment] = useState("");
  const [envMode, setEnvMode] = useState<EnvMode>("independent");
  const [deployTrigger, setDeployTrigger] = useState<DeployTrigger>("poller");
  const [generateHostname, setGenerateHostname] = useState(true);
  const [commentOnPullRequest, setComment] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const app = project.githubAuthMode === "app";
  const nameValue = name.trim() || branch;
  const branchNames = [...new Set(branches.map((item) => item.name))];

  async function refreshBranches() {
    if (project.primaryInstanceId === null) return;
    setLoadingBranches(true);
    try {
      const result = await api.getProjectBranches(project.primaryInstanceId, true);
      setBranches(result.branches);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load branches.");
    } finally {
      setLoadingBranches(false);
    }
  }

  async function submit() {
    if (!branch || busy) return;
    setBusy(true);
    setError("");
    const input: CreateInstanceInput = {
      branch,
      ...(name.trim() ? { name: name.trim() } : {}),
      environment: environment.trim() || null,
      envMode,
      deployTrigger,
      generateHostname,
      ...(app ? { commentOnPullRequest } : {}),
    };
    try {
      const created = await api.createInstance(project.id, input);
      notify.success(`${created.instanceName} is added. Its first deploy is starting.`);
      refreshProjects();
      onClose();
      navigate(projectPath(created));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the instance.");
      setBusy(false);
    }
  }

  return (
    <Panel open onOpenChange={onClose} title={`Add an instance of ${project.name}`}
      description="A second copy of the project on another branch, with its own containers, data and address."
      footer={<>
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" form="add-instance" disabled={busy || !branch || !nameValue}>{busy && <Loader size={14} className="spin" />}Create and deploy</Button>
      </>}>
      <form id="add-instance" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <Stack gap={3}>
          <Field label="Branch" htmlFor="new-instance-branch" hint="Any branch, including one another instance already follows. The instance can be pointed at another branch later.">
            <ActionSelect id="new-instance-branch" value={branch} onValueChange={setBranch} disabled={busy} placeholder="Choose a branch"
              options={branchNames.map((value) => ({ value, label: value }))}
              action={<Button type="button" variant="outline" size="icon-sm" onClick={() => void refreshBranches()} disabled={loadingBranches || busy} aria-label="Refresh branches">
                {loadingBranches ? <Loader size={13} className="spin" /> : <RefreshCw size={13} />}
              </Button>} />
          </Field>
          <Field label="Name" htmlFor="new-instance-name" hint="Unique within the project. Defaults to the branch name.">
            <Input id="new-instance-name" value={name} placeholder={branch || "Branch name"} maxLength={100} disabled={busy} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field label="Environment" htmlFor="new-instance-environment" hint="Optional label such as staging or preview.">
            <Input id="new-instance-environment" list="new-instance-environment-options" value={environment} maxLength={40} disabled={busy} onChange={(event) => setEnvironment(event.target.value)} />
            <datalist id="new-instance-environment-options">{environments.map((value) => <option key={value} value={value} />)}</datalist>
          </Field>
          <Field label="Variables" htmlFor="new-instance-env-mode">
            <AppSelect id="new-instance-env-mode" value={envMode} disabled={busy} onValueChange={(value) => setEnvMode(value === "shared_primary" ? "shared_primary" : "independent")}
              options={[{ value: "independent", label: "Its own variables" }, { value: "shared_primary", label: "The main instance's variables, read-only" }]} />
          </Field>
          {envMode === "shared_primary"
            ? <Alert><AlertDescription>It reads the main instance's variables each time it deploys, secrets included, and cannot change them. Give it its own for anything that must not see production values.</AlertDescription></Alert>
            : <Hint>It starts with no variables. Add its values on its Variables tab.</Hint>}
          <Field label="Deploy when" htmlFor="new-instance-trigger">
            <AppSelect id="new-instance-trigger" value={deployTrigger} disabled={busy} onValueChange={(value) => setDeployTrigger(value as DeployTrigger)} options={TRIGGERS} />
          </Field>
          <CheckRow title="Generate a hostname" hint="Reserve a URL under your default base domain. Without it the instance has no URL until you add one."
            control={<Checkbox checked={generateHostname} disabled={busy} onCheckedChange={(value) => setGenerateHostname(value === true)} />} />
          {app && <CheckRow title="Post the instance URL on the pull request" hint="Requires Pull requests: Read and write on the GitHub App."
            control={<Checkbox checked={commentOnPullRequest} disabled={busy} onCheckedChange={(value) => setComment(value === true)} />} />}
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        </Stack>
      </form>
    </Panel>
  );
}
