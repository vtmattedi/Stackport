import { Loader, Rocket } from "lucide-react";
import type { Credential, Instance, ProjectView } from "../../api/types";
import { StepsView } from "../deploy/RunView";
import { EnvManagerDialog } from "../EnvManagerDialog";
import { Button } from "../ui/button";
import { Panel } from "../ui/panel";
import { ConfigureStep } from "./ConfigureStep";
import styles from "./NewProjectWizard.module.scss";
import { SourceStep } from "./SourceStep";
import { useProjectSetup } from "./useProjectSetup";
import type { StageStatus } from "./wizardState";

const STAGES = [{ id: "source", label: "Files" }, { id: "configure", label: "Settings" }, { id: "deploy", label: "First deploy" }] as const;
const STEP_STATE = { idle: "next", running: "now", success: "done", failed: "failed" } as const satisfies Record<StageStatus, string>;

/** A new project from its files to its first deploy, or a draft picked up where it stopped. */
export function NewProjectWizard({ projects, credentials, resumeProject, onClose }: { projects: ProjectView[]; credentials: Credential[]; resumeProject?: Instance | null; onClose: () => void }) {
  const setup = useProjectSetup(resumeProject, onClose);
  const { state, set, project, busy, isGithub, failedStep, domain } = setup;
  const { stage, finished } = state;
  const at = STAGES.findIndex(({ id }) => id === stage);
  const site = domain ? `${state.useSsl ? "https" : "http"}://${domain}` : null;
  const fetching = state.fetchStatus === "running";

  const title = stage === "source" ? resumeProject ? `Finish ${resumeProject.name}` : "New project"
    : stage === "configure" ? `Set up ${project?.name ?? ""}` : finished ? `${project?.name} is live` : failedStep ? `${project?.name} was not deployed` : `Deploying ${project?.name}`;
  const description = stage === "source" ? "Nothing starts until you deploy." : stage === "configure" ? "This is what Stackport found. You can change all of it later."
    : finished ? site ? <a className="ext-link" href={site} target="_blank" rel="noreferrer">{site}</a> : "Add a hostname any time on the project page." : busy ? "Keep this open until it is done." : undefined;

  const footer = (stage !== "deploy" || finished || failedStep) && <div className={styles.footer}>
    {stage === "source" && <Button type="submit" form="project-source" disabled={busy}>{fetching && <Loader size={15} className="spin" />}{fetching ? isGithub ? "Fetching the code" : "Checking the files" : "Continue"}</Button>}
    {stage === "configure" && <Button type="button" onClick={setup.startDeploy} disabled={busy || setup.routingIncomplete || !state.composeFile || (isGithub && !state.branch)}><Rocket size={15} />Deploy</Button>}
    {stage === "configure" && setup.routingIncomplete && !setup.labelInvalid && <p className={styles.note}>Choose which service the address leads to.</p>}
    {stage === "deploy" && finished && <>
      <Button type="button" onClick={setup.openProject}>Open project</Button>
      {!resumeProject && <Button type="button" variant="outline" onClick={setup.addAnother}>Add another</Button>}
    </>}
    {stage === "deploy" && failedStep && <>
      <Button type="button" disabled={busy} onClick={() => void setup.runDeploy(failedStep.id)}>Try again</Button>
      <Button type="button" variant="outline" disabled={busy} onClick={() => set({ stage: "configure", error: "" })}>Change settings</Button>
    </>}
  </div>;

  return (
    <>
      <Panel open size="wide" onOpenChange={(open) => { if (!open) void setup.requestClose(); }} title={title} description={description} footer={footer}>
        <div key={stage} className={styles.form}>
          {stage !== "deploy" && <ol className={styles.stages} aria-label="Steps">{STAGES.map(({ id, label }, index) => <li key={id} data-state={index < at ? "done" : index === at ? "now" : "next"} aria-current={index === at ? "step" : undefined}>{label}</li>)}</ol>}
          {state.error && <p role="alert" className={styles.error}>{state.error}</p>}
          {stage === "source" && <SourceStep setup={setup} projects={projects} credentials={credentials} keepToken={!!resumeProject} />}
          {stage === "configure" && project && <ConfigureStep setup={setup} project={project} projects={projects} />}
          {stage === "deploy" && <StepsView steps={setup.deploySteps.map(({ id, label }) => ({ id, label, state: STEP_STATE[state.steps[id]] }))} ok={finished ? true : failedStep ? false : null} log={state.deployLog} />}
        </div>
      </Panel>
      {project && state.envEditorPath !== null && <EnvManagerDialog projectId={project.id} projectName={project.name} envFiles={state.envFiles} initialPath={state.envEditorPath}
        onEnvFilesChange={(envFiles) => set({ envFiles })} onClose={() => set({ envEditorPath: null })} />}
    </>
  );
}
