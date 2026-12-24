import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader, RefreshCw } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { api, ApiError } from "../../api/client";
import type { ActionSummary, Instance, ProjectDeploymentRevision } from "../../api/types";
import { useRunningActionRecords } from "../../context/ActionTracker";
import { useSystemActions, useSystemSelector } from "../../context/SystemContext";
import { followRun } from "../../lib/followedRun";
import { projectPath } from "../../lib/projectRoutes";
import { queryKeys } from "../../lib/queryKeys";
import { ActionSelect, AppSelect } from "../AppSelect";
import { RevisionPreview } from "../RevisionPreview";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { Panel } from "../ui/panel";
import { Hint, Prose } from "../ui/text";
import { ReplaceFilesFields, useReplacementFiles } from "./ReplaceFiles";
import { RunView, useRun } from "./RunView";
import styles from "./DeployPanel.module.scss";

export type DeployRequest =
  | { mode: "deploy"; instance: Instance }
  | { mode: "restart"; instance: Instance }
  /** No revision: the newest earlier one that was not rolled back from. */
  | { mode: "rollback"; instance: Instance; revision?: ProjectDeploymentRevision }
  /** Watch what already runs. */
  | { mode: "follow"; instance: Instance };

const DeployPanelContext = createContext<((request: DeployRequest) => void) | null>(null);

/** Opens the deploy panel over the current page, from anywhere: a project, the list, the overview or the search. */
export function useDeployPanel(): (request: DeployRequest) => void {
  const open = useContext(DeployPanelContext);
  if (!open) throw new Error("The deploy panel must be used inside DeployPanelProvider");
  return open;
}

export function DeployPanelProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<DeployRequest | null>(null);
  const [open, setOpen] = useState(false);
  const [round, setRound] = useState(0);
  const { pathname, search } = useLocation();
  const show = useCallback((next: DeployRequest) => {
    setRequest(next);
    setRound((count) => count + 1);
    setOpen(true);
  }, []);
  // A link inside the panel leads to a page, which the panel would cover.
  useEffect(() => { setOpen(false); }, [pathname, search]);
  return (
    <DeployPanelContext.Provider value={show}>
      {children}
      {request && <DeployPanel key={round} request={request} open={open} onClose={() => setOpen(false)} />}
    </DeployPanelContext.Provider>
  );
}

/** The review that starts a run of this kind again, or null when no review does. */
function reviewFor(kind: string): "deploy" | "restart" | "rollback" | null {
  if (kind === "restart" || kind === "rollback") return kind;
  return ["deploy", "compose", "build", "recreate", "force-rebuild", "pull", "upload"].includes(kind) ? "deploy" : null;
}

const runningOn = (records: ActionSummary[], instanceId: number) => records.find((record) => record.key === `project:${instanceId}:repo`) ?? null;

function DeployPanel({ request, open, onClose }: { request: DeployRequest; open: boolean; onClose: () => void }) {
  const live = useSystemSelector((snap) => snap.instances?.find((item) => item.id === request.instance.id) ?? null);
  const instance = live ?? request.instance;
  const running = runningOn(useRunningActionRecords(), instance.id);
  const [mode, setMode] = useState(request.mode);
  const [starting, setStarting] = useState(false);
  const [followed, setFollowed] = useState<ActionSummary | null>(running);
  // A run that this panel started, or that was already going when it opened.
  useEffect(() => { if (running) setFollowed(running); }, [running]);
  // One flag, so the run is not let go of between starting it and its first record: that would flash a toast.
  const watching = open && (followed !== null || starting);
  useEffect(() => {
    if (!watching) return;
    followRun(instance.id);
    return () => followRun(null);
  }, [watching, instance.id]);

  async function start(run: () => Promise<unknown>) {
    setStarting(true);
    try { await run(); } finally { setStarting(false); }
  }

  const title = { deploy: "Deploy", restart: "Restart", rollback: "Restore", follow: "Deploy" }[mode];
  if (followed) {
    const again = mode === "follow" ? reviewFor(followed.kind) : mode;
    return <FollowPanel key={followed.id} action={followed} instance={instance} open={open} onClose={onClose} onRetry={again ? () => { setMode(again); setFollowed(null); } : undefined} />;
  }
  if (mode === "follow") {
    return <Panel open={open} onOpenChange={onClose} title={instance.name} footer={<Button type="button" onClick={onClose}>Close</Button>}><Prose>Nothing is running on this project now.</Prose></Panel>;
  }
  const props = { instance, open, onClose, starting, start, title: `${title} ${instance.name}` };
  if (mode === "restart") return <ReviewRestart {...props} />;
  if (mode === "rollback") return <ReviewRollback {...props} revision={request.mode === "rollback" ? request.revision : undefined} />;
  return <ReviewDeploy {...props} />;
}

function FollowPanel({ action, instance, open, onClose, onRetry }: {
  action: ActionSummary; instance: Instance; open: boolean; onClose: () => void; onRetry?: () => void;
}) {
  const run = useRun(action, instance);
  const site = instance.domains?.[0];
  return (
    <Panel open={open} onOpenChange={onClose} title={run.title} description={run.subtitle}
      footer={run.ok === null ? <>
        {run.cancel && <Button type="button" variant="outline" disabled={run.cancelling} onClick={run.cancel}>{run.cancelling ? "Cancelling…" : "Cancel"}</Button>}
        <Button type="button" variant="outline" onClick={onClose}>Keep running in background</Button>
      </> : run.ok ? <>
        {site && action.kind !== "stop" && action.kind !== "stop-purge" && <Button asChild variant="outline"><a href={`${site.useSsl ? "https" : "http"}://${site.domain}`} target="_blank" rel="noreferrer">Open {site.domain}</a></Button>}
        <Button type="button" onClick={onClose}>Done</Button>
      </> : <>
        <Button asChild variant="outline"><Link to={projectPath(instance, "logs")}>See the logs</Link></Button>
        <Button type="button" variant="outline" onClick={onClose}>Close</Button>
        {onRetry && <Button type="button" onClick={onRetry}>Try again</Button>}
      </>}>
      <RunView run={run} />
    </Panel>
  );
}

interface ReviewProps {
  instance: Instance;
  title: string;
  open: boolean;
  onClose: () => void;
  starting: boolean;
  start: (run: () => Promise<unknown>) => Promise<void>;
}

/** The Cancel and Go buttons every review ends with. */
function ReviewFooter({ onClose, onStart, starting, disabled, label }: { onClose: () => void; onStart: () => void; starting: boolean; disabled?: boolean; label: string }) {
  return <>
    <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
    <Button type="button" onClick={onStart} disabled={disabled || starting}>{starting && <Loader size={14} className="spin" />}{label}</Button>
  </>;
}

type Build = "deploy" | "compose" | "recreate" | "force-rebuild" | "pull" | "upload";
const BUILDS: Record<Build, { label: string; hint: string }> = {
  deploy: { label: "The latest commit", hint: "Fetches the branch, builds what changed and replaces the containers that use it." },
  compose: { label: "The code already on this server", hint: "Nothing is fetched. Builds the code that is here and replaces what changed." },
  recreate: { label: "The code already here, every container new", hint: "Replaces every container, even when nothing about it changed." },
  "force-rebuild": { label: "The code already here, without the build cache", hint: "Builds every image from the start, which takes longer. Use it when a cached step is out of date." },
  pull: { label: "Only fetch the latest commit", hint: "Updates the code on this server. What is running stays as it is." },
  upload: { label: "New files from this device", hint: "Replaces the project's files, then builds and starts them." },
};

function ReviewDeploy({ instance, title, open, onClose, starting, start }: ReviewProps) {
  const { startProjectAction, refreshProjects } = useSystemActions();
  const github = instance.sourceType === "github";
  const [build, setBuild] = useState<Build>(github ? "deploy" : "compose");
  const [branch, setBranch] = useState(instance.desiredBranch ?? "");
  const files = useReplacementFiles(instance.id);
  const branches = useQuery({
    queryKey: [...queryKeys.project(instance.id), "branches"], queryFn: () => api.getProjectBranches(instance.id),
    enabled: open && github && !!instance.githubRepo, staleTime: 60_000, retry: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const [branchError, setBranchError] = useState("");
  const names = [...new Set([...(instance.desiredBranch ? [instance.desiredBranch] : []), ...(branches.data?.branches ?? instance.branches).map((item) => item.name)])];
  const fetches = build === "deploy" || build === "pull";
  const otherBranch = fetches && branch !== "" && branch !== instance.desiredBranch;

  async function refreshBranches() {
    setRefreshing(true);
    setBranchError("");
    try {
      await api.getProjectBranches(instance.id, true);
      await branches.refetch();
    } catch (error) {
      setBranchError(error instanceof ApiError ? error.message : "Could not read the branches.");
    } finally {
      setRefreshing(false);
    }
  }

  function run() {
    void start(async () => {
      if (build === "upload") { await files.upload(); refreshProjects(); }
      else await startProjectAction(instance.id, build, otherBranch ? { branch } : undefined);
    });
  }

  const blocked = instance.paused ? "This project is paused. Resume it before deploying."
    : fetches && !instance.githubRepo ? "No repository is connected. Set one in the project's settings."
    : fetches && !branch ? "Choose a branch to deploy." : null;

  return (
    <Panel open={open} onOpenChange={onClose} title={title}
      description="Replaces the version that is running. You can restore the current one afterwards."
      footer={<ReviewFooter onClose={onClose} onStart={run} starting={starting} disabled={!!blocked || (build === "upload" && !files.ready)}
        label={build === "pull" ? "Fetch now" : build === "upload" ? "Upload and deploy" : "Deploy now"} />}>
      <div className={styles.review}>
        <Field label="What to deploy" htmlFor="deploy-build" hint={BUILDS[build].hint}>
          <AppSelect id="deploy-build" value={build} onValueChange={(value) => setBuild(value as Build)}
            options={(github ? ["deploy", "compose", "recreate", "force-rebuild", "pull"] as Build[] : ["compose", "upload", "recreate", "force-rebuild"] as Build[])
              .map((value) => ({ value, label: BUILDS[value].label }))} />
        </Field>
        {github && fetches && (
          <Field label="Branch" htmlFor="deploy-branch" error={branchError || undefined}
            hint={otherBranch ? <>Only this deploy uses <span className="mono">{branch}</span>. The next push to {instance.desiredBranch ? <span className="mono">{instance.desiredBranch}</span> : "its own branch"} replaces it.</> : undefined}>
            <ActionSelect id="deploy-branch" value={branch} onValueChange={setBranch} placeholder="Choose a branch"
              options={names.map((name) => ({ value: name, label: name }))}
              action={<Button type="button" variant="outline" size="icon" onClick={() => void refreshBranches()} disabled={refreshing} aria-label="Refresh the list of branches" title="Refresh the list of branches">
                <RefreshCw size={14} className={refreshing ? "spin" : undefined} />
              </Button>} />
          </Field>
        )}
        {build === "upload" && <ReplaceFilesFields files={files} />}
        {blocked && <p className={styles.blocked} role="alert">{blocked}</p>}
        {fetches && !blocked && (
          <section className={styles.changes} aria-label="What changes">
            <RevisionPreview direction="deploy" queryKey={["project", instance.id, "deploy-preview", otherBranch ? branch : null]}
              load={() => api.getDeployPreview(instance.id, otherBranch ? branch : undefined)} />
          </section>
        )}
        {build !== "pull" && build !== "upload" && <Checks instance={instance} />}
      </div>
    </Panel>
  );
}

/** What would make the deploy fail or start badly, said before it runs. */
function Checks({ instance }: { instance: Instance }) {
  const variables = useQuery({ queryKey: ["project", instance.id, "compose-variables"], queryFn: () => api.getProjectComposeVariables(instance.id), retry: false });
  const policy = useQuery({ queryKey: queryKeys.projectComposePolicy(instance.id), queryFn: () => api.getProjectComposePolicy(instance.id), retry: false });
  const missing = (variables.data ?? []).filter((variable) => variable.definedIn === null && !variable.hasDefault);
  const refused = policy.data ? policy.data.violations.length + (policy.data.enforced ? policy.data.resolved.violations.length : 0) : 0;
  if (!variables.data && !policy.data) return null;
  return (
    <ul className={styles.checks}>
      {variables.data && (missing.length === 0
        ? <li data-tone="ok">No variables missing.</li>
        : <li data-tone="warn"><span>{missing.length === 1 ? "One variable has" : `${missing.length} variables have`} no value: <span className="mono">{missing.map(({ name }) => name).join(", ")}</span>. <Link className="ext-link" to={projectPath(instance, "variables")}>Set {missing.length === 1 ? "it" : "them"}</Link></span></li>)}
      {policy.data && (refused > 0
        ? <li data-tone="bad"><span>The Compose file breaks {refused === 1 ? "a rule" : `${refused} rules`} of this server, so the deploy will be refused. <Link className="ext-link" to={projectPath(instance)}>See how to fix it</Link></span></li>
        : policy.data.resolved.checked ? <li data-tone="ok">The Compose file follows this server's rules.</li>
        : policy.data.composeFile && <li data-tone="warn"><span>The Compose file could not be checked{policy.data.enforced && !policy.data.resolved.previewUnavailable ? ", so the deploy will be refused" : ""}. <Link className="ext-link" to={projectPath(instance)}>See why</Link></span></li>)}
    </ul>
  );
}

function ReviewRestart({ instance, title, open, onClose, starting, start }: ReviewProps) {
  const { startProjectAction } = useSystemActions();
  return (
    <Panel open={open} onOpenChange={onClose} title={title}
      footer={<ReviewFooter onClose={onClose} onStart={() => void start(() => startProjectAction(instance.id, "restart"))} starting={starting} disabled={instance.paused} label="Restart now" />}>
      <div className={styles.review}>
        <Prose>Starts the same version again, with the images already built. Nothing is fetched or built. The site does not answer for the few seconds this takes.</Prose>
        <Hint>Changed variables take effect with a restart.</Hint>
        {instance.paused && <p className={styles.blocked} role="alert">This project is paused. Resume it before restarting.</p>}
      </div>
    </Panel>
  );
}

function ReviewRollback({ instance, title, open, onClose, starting, start, revision }: ReviewProps & { revision?: ProjectDeploymentRevision }) {
  const { startProjectAction } = useSystemActions();
  const when = useMemo(() => revision ? new Date(revision.createdAt).toLocaleString() : null, [revision]);
  return (
    <Panel open={open} onOpenChange={onClose} title={title}
      description={when ? `Goes back to the version from ${when}. The current one stays in the list, so you can return to it.` : "Goes back to the version before this one, which stays in the list."}
      footer={<ReviewFooter onClose={onClose} onStart={() => void start(() => startProjectAction(instance.id, "rollback", revision ? { deploymentId: revision.id } : undefined))}
        starting={starting} disabled={instance.paused} label="Restore this version" />}>
      <div className={styles.review}>
        {instance.paused && <p className={styles.blocked} role="alert">This project is paused. Resume it before restoring a version.</p>}
        <RevisionPreview direction="rollback" queryKey={["project", instance.id, "rollback-preview", revision?.id ?? "default"]} load={() => api.getRollbackPreview(instance.id, revision?.id)} />
        <Hint>Variables are not part of a version. The ones saved now are used.</Hint>
      </div>
    </Panel>
  );
}
