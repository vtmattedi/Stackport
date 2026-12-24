import { useEffect, useReducer, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../api/client";
import type { ComposeEnvFileRef, GitHubBranch, Instance, ManagedDomain, ProjectEnvFile } from "../../api/types";
import { useRunningActionRecords, waitForActionResult } from "../../context/ActionTracker";
import { useSystem } from "../../context/SystemContext";
import { useActionOutput } from "../../hooks/useActionOutput";
import { followRun } from "../../lib/followedRun";
import { notify } from "../../lib/notify";
import { classificationDraft, classificationValue, organizationPatch } from "../../lib/projectClassification";
import { saveInstanceSettings } from "../../lib/saveOrganization";
import { useConfirm } from "../ConfirmDialog";
import { useGithubRepositories } from "./useGithubRepositories";
import { IDLE_STEPS, INITIAL, LOG_LIMIT, draftKey, errorMessage, readDraftConfiguration, reducer, type DeployStepId, type SavedConfiguration, type Source } from "./wizardState";

const defaultBase = (domains: ManagedDomain[]): number | null => domains.find((d) => d.isDefault)?.id ?? domains[0]?.id ?? null;

/**
 * Sets a project up in three stages. Source creates it and fetches its files without
 * starting anything, configure gathers every setting, and deploy applies them and
 * starts the containers once, in that order.
 */
export function useProjectSetup(resumeProject: Instance | null | undefined, onClose: () => void) {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { refreshProjects, startProjectAction, issueProjectDomainSsl } = useSystem();
  const [state, set] = useReducer(reducer, INITIAL);
  const closing = useRef(false);
  const organizationForm = useRef<HTMLFormElement>(null);
  const runIdRef = useRef(0);
  const logTargetRef = useRef<"fetch" | "deploy">("fetch");
  // A ref, not state: the SSL step reads it in the same run that the domain step set it.
  const routedDomainRef = useRef<{ id: number; key: string; sslActionId?: string } | null>(null);
  const { project, source } = state;
  const { stage, branch, composeFile, trigger, domainLabel, domainBaseId, ingress, useSsl } = state;
  const github = useGithubRepositories();
  const sourceChosen = useRef(false);
  const sourceChoice: "app" | "token" | "upload" = source === "upload" ? "upload" : state.authMode === "app" ? "app" : "token";
  function pickSource(choice: "app" | "token" | "upload") {
    sourceChosen.current = true;
    if (choice === "upload") set({ source: "upload", error: "" });
    else if (choice === "app") set({ source: "github", authMode: "app", error: "" });
    else set({ source: "github", authMode: "token", appRepo: null, error: "" });
  }
  // When the GitHub App is set up it is the way in; with nothing typed yet, start there. Resuming a project keeps what it already uses.
  const startedOnApp = useRef(false);
  useEffect(() => {
    if (startedOnApp.current || github.loading) return;
    startedOnApp.current = true;
    if (github.appReady && !sourceChosen.current && !resumeProject) set((s) => (s.project || s.repo || s.source !== "github" ? {} : { authMode: "app" }));
  }, [github.loading, github.appReady]);
  useEffect(() => {
    if (stage !== "configure" || !project?.importPending) return;
    try {
      const draft: SavedConfiguration = { branch, composeFile, trigger, domainLabel, domainBaseId, ingress, useSsl };
      sessionStorage.setItem(draftKey(project), JSON.stringify(draft));
    } catch { /* Setup can continue without browser storage. */ }
  }, [stage, project, branch, composeFile, trigger, domainLabel, domainBaseId, ingress, useSsl]);
  // A new project can only be routed to a base domain or a subdomain of one, so the hostname is picked from those.
  const [baseDomains, setBaseDomains] = useState<ManagedDomain[] | null>(null);
  const [baseDomainsFailed, setBaseDomainsFailed] = useState(false);
  const [baseDomainsTry, setBaseDomainsTry] = useState(0);
  useEffect(() => {
    let live = true;
    setBaseDomainsFailed(false);
    api.getManagedDomains()
      .then(({ domains }) => { if (live) { setBaseDomains(domains); set((s) => ({ domainBaseId: s.domainBaseId ?? defaultBase(domains) })); } })
      .catch(() => { if (live) setBaseDomainsFailed(true); });
    return () => { live = false; };
  }, [baseDomainsTry]);

  const busy = state.fetchStatus === "running" || state.loadingBranches || Object.values(state.steps).includes("running");
  const isGithub = source === "github";
  const organization = project ? organizationPatch(project, state.groupName, state.classification) : {};
  /** Labels typed before the draft was closed are kept with it. */
  async function saveOrganization(target: Instance) {
    if (Object.keys(organization).length === 0) return;
    await saveInstanceSettings(target, organization).catch((error: unknown) => notify.error(error, "The group and labels were not saved"));
  }

  useEffect(() => {
    if (!resumeProject) return;
    const resumedSource: Source = resumeProject.sourceType === "upload" ? "upload" : "github";
    set({
      project: resumeProject,
      source: resumedSource,
      name: resumeProject.name,
      nameEdited: true,
      groupName: resumeProject.groupName ?? "",
      classification: classificationDraft(resumeProject.classification),
      repo: resumeProject.githubRepo ?? "",
      authMode: resumeProject.githubAuthMode === "app" ? "app" : "token",
      appRepo: resumeProject.githubInstallationId && resumeProject.githubRepositoryId
        ? { installationId: resumeProject.githubInstallationId, repositoryId: resumeProject.githubRepositoryId }
        : null,
      credentialId: resumeProject.githubCredentialId,
    });
    if (resumeProject.composeFile) void enterConfigure(resumeProject.id, resumedSource);
    // Runs once for the project the wizard was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeProject?.id]);

  // Live output for whichever stage is running, attached through the action tracker;
  // the final action record replaces it when it ends.
  const runningList = useRunningActionRecords();
  const running = project ? runningList.find((r) => r.key === `project:${project.id}:repo`) ?? null : null;
  const output = useActionOutput(running?.id ?? null);
  // The panel shows it already, so it needs no message in the corner.
  const projectId = project?.id ?? null;
  useEffect(() => {
    followRun(projectId);
    return () => followRun(null);
  }, [projectId]);
  useEffect(() => {
    if (!running || !output.text) return;
    if (logTargetRef.current === "fetch" && (running.kind === "pull" || running.kind === "upload")) {
      set({ fetchLog: output.text.slice(-LOG_LIMIT) });
    } else if (logTargetRef.current === "deploy" && (running.kind === "pull" || running.kind === "compose" || running.kind === "build")) {
      set({ deployLog: output.text.slice(-LOG_LIMIT) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [output.text]);

  // ── Source ────────────────────────────────────────────────────────────────

  async function submitSource(event: React.FormEvent) {
    event.preventDefault();
    if (source === "upload" && !state.composeUpload) {
      set({ error: "Choose a Compose file first." });
      return;
    }
    if (!project && source === "github" && state.authMode === "app" && !state.appRepo) {
      set({ error: "Choose a repository." });
      return;
    }
    const runId = ++runIdRef.current;
    set({ error: "", fetchStatus: "running", fetchLog: "" });
    let target = project;
    try {
      if (!target) {
        const common = { name: state.name.trim(), groupName: state.groupName.trim() || null, classification: classificationValue(state.classification), deferDefaultHostname: true };
        const created = await api.createProject(source === "upload"
          ? { ...common, sourceType: "upload" }
          : state.authMode === "app" && state.appRepo
            ? { ...common, githubApp: state.appRepo }
            : { ...common, githubRepo: state.repo.trim(), githubCredentialId: state.credentialId ?? undefined });
        target = created.instances.find((instance) => instance.isPrimary) ?? created.instances[0];
        refreshProjects();
      } else if (isGithub && target.githubAuthMode !== "app" && (target.githubRepo !== state.repo.trim() || target.githubCredentialId !== state.credentialId)) {
        // A failed clone is usually a typo in the repo or the wrong token: let a retry fix both.
        await api.updateProject(target.projectId, { githubRepo: state.repo.trim(), githubCredentialId: state.credentialId });
        target = await api.getInstance(target.id);
      }
      if (runIdRef.current !== runId) return;
      set({ project: target });
    } catch (err) {
      if (runIdRef.current !== runId) return;
      set({ fetchStatus: "failed", error: errorMessage(err, "The project was not created.") });
      return;
    }

    logTargetRef.current = "fetch";
    const ok = isGithub ? await fetchFromGithub(target, runId) : await stageUpload(target, runId);
    if (runIdRef.current !== runId) return;
    if (!ok) return;
    set({ fetchStatus: "success" });
    await enterConfigure(target.id, source);
  }

  async function fetchFromGithub(target: Instance, runId: number): Promise<boolean> {
    set({ fetchLog: "Cloning repository...\n" });
    const final = await startProjectAction(target.id, "pull");
    if (runIdRef.current !== runId) return false;
    if (final?.log) set({ fetchLog: final.log });
    if (!final?.ok) {
      set({ fetchStatus: "failed", error: "The repository could not be fetched. Check its name and the token." });
      return false;
    }
    return true;
  }

  async function stageUpload(target: Instance, runId: number): Promise<boolean> {
    set({ fetchLog: "Uploading files...\n" });
    try {
      const supportFiles = state.supportFiles
        .filter((f): f is { file: File; path: string } => f.file !== null && f.path.trim().length > 0)
        .map((f) => ({ file: f.file, path: f.path.trim() }));
      const started = await api.uploadProjectCompose(target.id, state.composeUpload!, supportFiles, { deploy: false });
      if (!started.started) {
        set({ fetchStatus: "failed", error: started.error ?? "An action is already running for this project" });
        return false;
      }
      const final = started.action ? await waitForActionResult(started.action.id) : null;
      if (runIdRef.current !== runId) return false;
      if (final?.log) set({ fetchLog: final.log });
      if (!final?.ok) {
        set({ fetchStatus: "failed", error: "The files have a problem. Look at the output, fix them and try again." });
        return false;
      }
      return true;
    } catch (err) {
      if (runIdRef.current !== runId) return false;
      set({ fetchStatus: "failed", error: errorMessage(err, "Upload failed") });
      return false;
    }
  }

  // ── Configure ─────────────────────────────────────────────────────────────

  async function enterConfigure(projectId: number, projectSource: Source) {
    const [fresh, envFiles, branchData, system, webhook] = await Promise.all([
      api.getInstance(projectId),
      api.listProjectEnvFiles(projectId).catch(() => [] as ProjectEnvFile[]),
      projectSource === "github"
        ? api.getProjectBranches(projectId).catch((err: unknown) => ({ branches: [] as GitHubBranch[], desiredBranch: null, error: errorMessage(err, "Couldn't list branches") }))
        : Promise.resolve({ branches: [] as GitHubBranch[], desiredBranch: null }),
      api.getSystem().catch(() => null),
      projectSource === "github" ? api.getProjectWebhook(projectId).catch(() => null) : Promise.resolve(null),
    ]).catch((err: unknown) => {
      set({ error: errorMessage(err, "Failed to load the project") });
      return [null, [], { branches: [], desiredBranch: null }, null, null] as const;
    });
    if (!fresh) return;
    const draft = resumeProject ? readDraftConfiguration(fresh) : {};
    const savedRoute = resumeProject?.importPending
      ? fresh.domains?.find((route) => route.managedDomainId && route.label)
      : undefined;
    const preferredCompose = draft.composeFile && fresh.availableComposeFiles.includes(draft.composeFile)
      ? draft.composeFile : fresh.composeFile ?? fresh.availableComposeFiles[0] ?? "";
    // Without a branch list (rate limit, token scope) fall back to a typed name; "main" is the common default.
    const branch = fresh.desiredBranch ?? branchData.desiredBranch ?? (projectSource === "github" ? "main" : "");
    set({
      stage: "configure",
      project: fresh,
      groupName: fresh.groupName ?? "",
      classification: classificationDraft(fresh.classification),
      envFiles,
      branches: branchData.branches,
      branchesError: "error" in branchData ? branchData.error : "",
      branch,
      checkedOutBranch: "",
      // A new GitHub project starts on the webhook when Stackport can receive one (HTTPS
      // domain); a resumed project keeps whatever trigger it already has.
      trigger: !resumeProject && projectSource === "github" ? (webhook?.available && fresh.githubAuthMode !== "app" ? "webhook" : "poller") : fresh.deployTrigger,
      webhookAvailable: !!webhook?.available && fresh.githubAuthMode !== "app",
      sslReady: !!(system?.certbot?.available && system.certbot.emailConfigured),
      ...(savedRoute ? {
        domainBaseId: savedRoute.managedDomainId,
        domainLabel: savedRoute.label ?? "",
        ingress: savedRoute.service && savedRoute.containerPort ? `${savedRoute.service}:${savedRoute.containerPort}` : "",
        useSsl: savedRoute.useSsl,
      } : {}),
      ...draft,
      composeFile: preferredCompose,
    });
    void loadEnvRefs(projectId, preferredCompose || undefined);
  }

  async function loadEnvRefs(projectId: number, composeFile?: string) {
    const refs = await api.getProjectComposeEnvFiles(projectId, composeFile).catch(() => [] as ComposeEnvFileRef[]);
    set({ envRefs: refs });
  }

  async function refreshBranches() {
    if (!project) return;
    set({ loadingBranches: true });
    try {
      const data = await api.getProjectBranches(project.id, true);
      set({ branches: data.branches, branchesError: "" });
    } catch (err) {
      set({ error: errorMessage(err, "Failed to load branches") });
    } finally {
      set({ loadingBranches: false });
    }
  }

  /** Switching branch checks it out right away so the compose files, services and env hints match it. */
  async function changeBranch(branch: string) {
    if (!project || branch === state.branch) return;
    const previous = state.branch;
    set({ branch, loadingBranches: true, error: "" });
    logTargetRef.current = "fetch";
    const final = await startProjectAction(project.id, "pull", { branch });
    if (!final?.ok) {
      set({ branch: previous, loadingBranches: false, error: `Couldn't check out ${branch}.` });
      return;
    }
    const fresh = await api.getInstance(project.id).catch(() => project);
    const composeFile = fresh.availableComposeFiles.includes(state.composeFile) ? state.composeFile : fresh.composeFile ?? fresh.availableComposeFiles[0] ?? "";
    set({ project: fresh, composeFile, checkedOutBranch: branch, loadingBranches: false });
    void loadEnvRefs(fresh.id, composeFile || undefined);
  }

  function changeComposeFile(composeFile: string) {
    set({ composeFile });
    if (project) void loadEnvRefs(project.id, composeFile);
  }

  const managedEnvPaths = new Set(state.envFiles.map((file) => file.relativePath));
  const missingEnvRefs = state.envRefs.filter((ref) => !ref.existsInSource && !managedEnvPaths.has(ref.path));
  const blockingEnvRefs = missingEnvRefs.filter((ref) => ref.required);
  const [ingressService = "", ingressPort = ""] = state.ingress.split(":");
  const chosenBase = baseDomains?.find((d) => d.id === state.domainBaseId) ?? null;
  const label = state.domainLabel.trim().toLowerCase();
  // One label, or @ for the bare domain: the same rule the server applies, so a full hostname is caught before anything is deployed.
  const labelInvalid = label !== "" && label !== "@" && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label);
  const domain = chosenBase && label && !labelInvalid ? (label === "@" ? chosenBase.name : `${label}.${chosenBase.name}`) : "";
  const routingIncomplete = (!!domain && !state.ingress) || labelInvalid || (label !== "" && !chosenBase && !!baseDomains?.length);

  // ── Deploy ────────────────────────────────────────────────────────────────

  const deploySteps: { id: DeployStepId; label: string }[] = [
    ...(isGithub ? [{ id: "checkout" as const, label: state.branch ? `Fetch ${state.branch}` : "Fetch the code" }] : []),
    { id: "settings", label: "Save the settings" },
    { id: "compose", label: "Build and start" },
    ...(domain ? [{ id: "domain" as const, label: `Send ${domain} to ${ingressService}` }] : []),
    ...(domain && state.useSsl ? [{ id: "ssl" as const, label: "Get a certificate" }] : []),
    { id: "finish", label: "Finish" },
  ];

  function startDeploy() {
    if (organizationForm.current && !organizationForm.current.reportValidity()) return;
    set({ stage: "deploy", steps: IDLE_STEPS, deployLog: "", error: "", finished: false });
    void runDeploy(deploySteps[0].id);
  }

  async function runDeploy(from: DeployStepId) {
    if (!project) return;
    const runId = ++runIdRef.current;
    const order = deploySteps.map((step) => step.id);
    let current = project;
    logTargetRef.current = "deploy";
    for (const id of order.slice(order.indexOf(from))) {
      if (runIdRef.current !== runId) return;
      set((s) => ({ steps: { ...s.steps, [id]: "running" }, error: "" }));
      try {
        const result = await runDeployStep(id, current);
        if (result.project) current = result.project;
        if (result.log) set((s) => ({ deployLog: `${s.deployLog}${result.log}\n`.slice(-LOG_LIMIT) }));
        if (!result.ok) {
          set((s) => ({ steps: { ...s.steps, [id]: "failed" }, error: result.error ?? "This step failed. The output says why." }));
          return;
        }
      } catch (err) {
        set((s) => ({ steps: { ...s.steps, [id]: "failed" }, error: errorMessage(err, "This step failed") }));
        return;
      }
      set((s) => ({ steps: { ...s.steps, [id]: "success" } }));
    }
    set({ project: current, finished: true });
    clearDraft(current);
    refreshProjects();
  }

  async function runDeployStep(id: DeployStepId, current: Instance): Promise<{ ok: boolean; project?: Instance; log?: string; error?: string }> {
    switch (id) {
      case "checkout": {
        set((s) => ({ deployLog: `${s.deployLog}$ checkout ${state.branch || "default branch"}\n` }));
        const final = await startProjectAction(current.id, "pull", state.branch ? { branch: state.branch } : undefined);
        return final?.ok ? { ok: true } : { ok: false, error: "The branch could not be fetched. The output says why." };
      }
      case "settings": {
        let updated = current;
        const patch = organizationPatch(current, state.groupName, state.classification);
        if (isGithub || Object.keys(patch).length) updated = await saveInstanceSettings(current, patch, isGithub ? { desiredBranch: state.branch || null } : {});
        if (state.composeFile && state.composeFile !== updated.composeFile) updated = await api.setProjectComposeFile(current.id, state.composeFile);
        set({ project: updated });
        return { ok: true, project: updated, log: "Settings saved." };
      }
      case "compose": {
        const final = await startProjectAction(current.id, "compose");
        return final?.ok ? { ok: true } : { ok: false, error: "The containers did not start. The output says why. Change the settings or try again." };
      }
      case "domain": {
        if (!chosenBase) return { ok: false, error: "Choose a base domain for the hostname." };
        const key = `${domain}|${state.ingress}|${state.useSsl}`;
        if (routedDomainRef.current?.key === key) return { ok: true, log: `${domain} is already routed.` };
        const existing = current.domains?.find((route) => route.managedDomainId === chosenBase.id && route.label === label
          && route.service === ingressService && route.containerPort === Number(ingressPort) && route.useSsl === state.useSsl);
        if (existing) {
          routedDomainRef.current = { id: existing.id, key };
          return { ok: true, log: `${domain} is already routed.` };
        }
        // Retrying after the domain or route changed in Configure: replace the one this wizard added.
        if (routedDomainRef.current) await api.removeProjectDomain(current.id, routedDomainRef.current.id).catch(() => undefined);
        const added = await api.addManagedProjectDomain(current.id, { managedDomainId: chosenBase.id, label, service: ingressService, containerPort: Number(ingressPort), allowHttp: !state.useSsl });
        routedDomainRef.current = { id: added.id, key, sslActionId: added.sslActionId };
        return { ok: true, log: `Routed ${domain} to ${ingressService}:${ingressPort}. Nginx rebuild queued.` };
      }
      case "ssl": {
        const domainId = routedDomainRef.current?.id;
        if (domainId == null) return { ok: false, error: "The domain wasn't added, so there's nothing to certify." };
        const sslActionId = routedDomainRef.current?.sslActionId;
        if (routedDomainRef.current) routedDomainRef.current.sslActionId = undefined;
        const final = sslActionId ? await waitForActionResult(sslActionId) : await issueProjectDomainSsl(current.id, domainId);
        return final?.ok
          ? { ok: true, log: final.log }
          : { ok: false, log: final?.log, error: "No certificate was issued. Check that the hostname points at this server, then try again." };
      }
      case "finish": {
        await api.finishProjectImport(current.id);
        const fresh = await api.getInstance(current.id);
        if (!isGithub || state.trigger === fresh.deployTrigger) return { ok: true, project: fresh };
        const result = await api.setDeployTrigger(current.id, state.trigger);
        const warning = result.installError ?? result.warning;
        if (warning) notify.error(new Error(warning), "New commits may not deploy");
        return { ok: true, project: result.project };
      }
    }
  }

  const failedStep = deploySteps.find((step) => state.steps[step.id] === "failed");

  // ── Closing ───────────────────────────────────────────────────────────────

  async function requestClose() {
    if (busy || closing.current) return;
    closing.current = true;
    try {
      if (project && !state.finished) {
        if (!resumeProject) {
          const mayRun = state.steps.compose !== "idle";
          const discard = await confirm({
            title: `Discard ${project.name}?`,
            description: mayRun ? "Discarding stops its containers and removes the project. A kept draft waits in the projects list." : "A kept draft waits in the projects list, so you can finish later.",
            confirmLabel: "Discard", cancelLabel: "Keep draft", destructive: true,
          });
          onClose();
          if (discard) await discardProject(project, mayRun);
          else await saveOrganization(project);
          refreshProjects();
          return;
        }
        await saveOrganization(project);
      }
      onClose();
    } finally { closing.current = false; }
  }

  async function discardProject(target: Instance, stopFirst: boolean) {
    if (stopFirst) {
      const stopped = await startProjectAction(target.id, "stop");
      if (!stopped?.ok) {
        notify.error(new Error("Its containers didn't stop, so the project was kept. Stop and delete it from its page."), `Couldn't discard ${target.name}`);
        return;
      }
    }
    try {
      await api.deleteProject(target.projectId);
      clearDraft(target);
      notify.success(`${target.name} discarded.`);
    } catch (err) {
      notify.error(err, `Couldn't discard ${target.name}`);
    }
  }

  function clearDraft(target: Instance) {
    try { sessionStorage.removeItem(draftKey(target)); } catch { /* Browser storage is optional. */ }
  }

  function addAnother() {
    runIdRef.current += 1;
    routedDomainRef.current = null;
    set({ ...INITIAL, domainBaseId: defaultBase(baseDomains ?? []), authMode: github.appReady ? "app" : "token" });
  }

  function openProject() {
    if (!project) return;
    onClose();
    navigate(`/instances/${project.id}`);
  }

  return {
    state, set, github, project, isGithub, busy, sourceChoice, pickSource, submitSource, requestClose,
    refreshBranches, changeBranch, changeComposeFile, missingEnvRefs, blockingEnvRefs,
    baseDomains, baseDomainsFailed, retryBaseDomains: () => setBaseDomainsTry((n) => n + 1), label, labelInvalid, domain, routingIncomplete, ingressService,
    organizationForm, deploySteps, failedStep, startDeploy, runDeploy, addAnother, openProject,
  };
}
export type ProjectSetup = ReturnType<typeof useProjectSetup>;
