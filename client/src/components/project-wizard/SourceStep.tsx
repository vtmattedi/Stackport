import { Plus, X } from "lucide-react";
import { Link } from "react-router-dom";
import type { Credential, ProjectView } from "../../api/types";
import settings from "../../pages/project/settings/Settings.module.scss";
import { GitHubTokenSelect } from "../GitHubTokenSelect";
import { ProjectOrganizationFields } from "../ProjectClassificationFields";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { Input } from "../ui/input";
import { GithubRepositoryField } from "./GithubRepositoryField";
import styles from "./NewProjectWizard.module.scss";
import type { ProjectSetup } from "./useProjectSetup";
import { nameFromRepo } from "./wizardState";

/** Where the project's files come from, and what it is called. */
export function SourceStep({ setup, projects, credentials, keepToken }: { setup: ProjectSetup; projects: ProjectView[]; credentials: Credential[]; keepToken: boolean }) {
  const { state, set, github, sourceChoice } = setup;
  const fetching = state.fetchStatus === "running";
  const locked = !!setup.project || fetching;
  const choices = [
    { id: "app", title: "GitHub", text: github.appReady ? "Pick from your repositories" : github.loading ? "Looking…" : "Not connected yet", off: !github.appReady },
    { id: "token", title: "Repository link", text: "Public, or with a token", off: false },
    { id: "upload", title: "Upload", text: "A Compose file from here", off: false },
  ] as const;
  return (
    <form id="project-source" className={styles.form} onSubmit={(event) => void setup.submitSource(event)}>
      <fieldset className={styles.choices}>
        <legend className="sr-only">Where the files come from</legend>
        {choices.map(({ id, title, text, off }) => (
          <label key={id}>
            <input type="radio" name="project-source" className="sr-only" checked={sourceChoice === id} disabled={locked || off} onChange={() => setup.pickSource(id)} />
            <strong>{title}</strong><span>{text}</span>
          </label>
        ))}
      </fieldset>
      {!github.loading && !github.appReady && sourceChoice !== "upload" && <p className={styles.note}><Link className="ext-link" to="/settings/git">Connect GitHub</Link> to pick from a list and deploy on every push.</p>}

      {sourceChoice === "app" && <GithubRepositoryField github={github} projects={projects} value={state.appRepo} disabled={fetching}
        onChange={(choice) => set((s) => ({ appRepo: choice ? { installationId: choice.installationId, repositoryId: choice.repositoryId } : null, repo: choice?.fullName ?? "", name: choice && !s.nameEdited ? nameFromRepo(choice.fullName) : s.name }))} />}
      {sourceChoice === "token" && <div className={settings.fields}>
        <Field label="Repository" htmlFor="wizard-repo"><Input id="wizard-repo" placeholder="owner/repo or a GitHub link" autoCapitalize="none" value={state.repo} disabled={fetching} required onChange={(event) => set((s) => ({ repo: event.target.value, name: s.nameEdited ? s.name : nameFromRepo(event.target.value) }))} /></Field>
        <Field label="Token" optional htmlFor="wizard-github-token" hint="Only for a private repository."><GitHubTokenSelect id="wizard-github-token" credentials={credentials} value={state.credentialId} onValueChange={(credentialId) => set({ credentialId })} disabled={fetching} autoSelectDefault={!keepToken} /></Field>
      </div>}
      {sourceChoice === "upload" && <>
        <Field label="Compose file" htmlFor="wizard-compose-upload"><Input id="wizard-compose-upload" type="file" accept=".yml,.yaml" disabled={fetching} onChange={(event) => set({ composeUpload: event.target.files?.[0] ?? null })} /></Field>
        <Field label="Other files it needs" optional hint={state.supportFiles.length > 0 ? "The path is where the Compose file expects it, such as nginx/nginx.conf." : undefined}>
          <div className="grid gap-2">
            {state.supportFiles.map((entry, index) => (
              <div key={index} className={styles.file}>
                <Input type="file" aria-label="File" disabled={fetching} onChange={(event) => {
                  const file = event.target.files?.[0] ?? null;
                  set((s) => ({ supportFiles: s.supportFiles.map((old, i) => i === index ? { file, path: old.path || file?.name || "" } : old) }));
                }} />
                <Input aria-label="Path" placeholder="path" value={entry.path} disabled={fetching} onChange={(event) => set((s) => ({ supportFiles: s.supportFiles.map((old, i) => i === index ? { ...old, path: event.target.value } : old) }))} />
                <Button type="button" variant="ghost" size="icon" aria-label="Remove file" disabled={fetching} onClick={() => set((s) => ({ supportFiles: s.supportFiles.filter((_, i) => i !== index) }))}><X size={15} /></Button>
              </div>
            ))}
            <div><Button type="button" variant="outline" disabled={fetching} onClick={() => set((s) => ({ supportFiles: [...s.supportFiles, { file: null, path: "" }] }))}><Plus size={15} />Add a file</Button></div>
          </div>
        </Field>
      </>}

      <Field label="Name" htmlFor="wizard-name"><Input id="wizard-name" placeholder="My API" value={state.name} disabled={locked} required onChange={(event) => set({ name: event.target.value, nameEdited: true })} /></Field>
      {!locked && <details className={styles.more} onInvalidCapture={(event) => { event.currentTarget.open = true; }}>
        <summary>Group and labels</summary>
        <ProjectOrganizationFields group={state.groupName} onGroupChange={(groupName) => set({ groupName })} classification={state.classification} onClassificationChange={(classification) => set({ classification })} projects={projects} />
      </details>}
      {state.fetchLog && (fetching || state.fetchStatus === "failed") && <pre className={styles.log}>{state.fetchLog}</pre>}
    </form>
  );
}
