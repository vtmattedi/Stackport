import { Loader, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import type { Instance, ProjectView } from "../../api/types";
import settings from "../../pages/project/settings/Settings.module.scss";
import { SwitchRow } from "../../pages/project/settings/parts";
import { AppSelect } from "../AppSelect";
import { ProjectOrganizationFields } from "../ProjectClassificationFields";
import { ProjectIngressSelect } from "../ProjectIngressSelect";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { Input } from "../ui/input";
import styles from "./NewProjectWizard.module.scss";
import type { ProjectSetup } from "./useProjectSetup";
import { TRIGGERS } from "./wizardState";

/** What Stackport found in the files, to confirm or change before the first deploy. */
export function ConfigureStep({ setup, project, projects }: { setup: ProjectSetup; project: Instance; projects: ProjectView[] }) {
  const { state, set, busy, isGithub, missingEnvRefs, blockingEnvRefs, baseDomains, domain, label } = setup;
  const triggers = TRIGGERS.filter(({ value }) => value !== "webhook" || state.webhookAvailable);
  const app = project.githubAuthMode === "app";
  return (
    <div className={styles.form}>
      <section className={styles.part}>
        <h3>Code</h3>
        <div className={settings.fields}>
          {isGithub && <Field label="Branch" htmlFor="wizard-branch" hint={state.branches.length === 0 && state.branchesError ? "GitHub did not list the branches, so type the name." : undefined}>
            {state.branches.length === 0 ? <Input id="wizard-branch" placeholder="main" value={state.branch} disabled={busy} onChange={(event) => set({ branch: event.target.value.trim() })} />
              : <div className="flex gap-2"><div className="min-w-0 flex-1"><AppSelect id="wizard-branch" value={state.branch} disabled={busy} options={state.branches.map(({ name }) => ({ value: name, label: name }))} onValueChange={(branch) => void setup.changeBranch(branch)} /></div>
                <Button type="button" variant="outline" size="icon" aria-label="Read the branches again" title="Read the branches again" disabled={busy} onClick={() => void setup.refreshBranches()}>{state.loadingBranches ? <Loader size={15} className="spin" /> : <RefreshCw size={15} />}</Button></div>}
          </Field>}
          <Field label="Compose file" htmlFor="wizard-compose">
            {project.availableComposeFiles.length > 1 ? <AppSelect id="wizard-compose" value={state.composeFile} disabled={busy} options={project.availableComposeFiles.map((file) => ({ value: file, label: file }))} onValueChange={setup.changeComposeFile} />
              : <Input id="wizard-compose" readOnly value={state.composeFile || "None found"} aria-invalid={!state.composeFile} />}
          </Field>
          {isGithub && <Field label="Deploy new commits" htmlFor="wizard-trigger" hint={app && state.trigger === "poller" ? "The GitHub App also reports pushes right away." : TRIGGERS.find(({ value }) => value === state.trigger)?.hint}>
            <AppSelect id="wizard-trigger" value={state.trigger} disabled={busy} options={triggers} onValueChange={(value) => { const found = triggers.find((trigger) => trigger.value === value); if (found) set({ trigger: found.value }); }} />
          </Field>}
        </div>
        {!state.composeFile && <p role="alert" className={styles.warning}>Stackport needs a Compose file. Choose another branch, or add one to the project.</p>}
      </section>

      <section className={styles.part}>
        <header><h3>Variables</h3><Button type="button" variant="outline" disabled={busy} onClick={() => set({ envEditorPath: undefined })}>Edit variables</Button></header>
        {state.envFiles.length + missingEnvRefs.length === 0 ? <p className={styles.note}>The Compose file asks for none.</p> : (
          <ul className={styles.list}>
            {missingEnvRefs.map((ref) => <li key={ref.path} data-missing={ref.required || undefined}><span className="mono">{ref.path}</span><span>{ref.required ? "Missing" : "Optional"}, used by {ref.services.join(", ")}</span><Button type="button" variant="outline" size="sm" disabled={busy} aria-label={`Create ${ref.path}`} onClick={() => set({ envEditorPath: ref.path })}>Create</Button></li>)}
            {state.envFiles.map((file) => <li key={file.id}><span className="mono">{file.relativePath}</span><span>{file.variables.length} {file.variables.length === 1 ? "variable" : "variables"}</span><Button type="button" variant="ghost" size="sm" disabled={busy} aria-label={`Edit ${file.relativePath}`} onClick={() => set({ envEditorPath: file.relativePath })}>Edit</Button></li>)}
          </ul>
        )}
        {blockingEnvRefs.length > 0 && <p role="alert" className={styles.warning}>The project cannot start without {blockingEnvRefs.map((ref) => ref.path).join(" and ")}.</p>}
      </section>

      <section className={styles.part}>
        <h3>Hostname <small>optional</small></h3>
        {setup.baseDomainsFailed ? <p className={styles.note}>The base domains could not be read. <Button type="button" variant="outline" size="sm" onClick={setup.retryBaseDomains}>Try again</Button></p>
          : baseDomains?.length === 0 ? <p className={styles.note}><Link className="ext-link" to="/domains/base">Add a base domain</Link> to give projects a hostname.</p> : <>
            <div className={settings.fields}>
              <Field label="Address" htmlFor="wizard-hostname" error={setup.labelInvalid ? "One word without dots, such as shop, or @ for the domain itself." : undefined} hint={domain && label === "@" ? `${domain}. www.${domain} leads there too.` : domain || undefined}>
                <div className="flex gap-2"><Input id="wizard-hostname" className="min-w-0 flex-1" placeholder="shop" autoCapitalize="none" value={state.domainLabel} disabled={busy || !baseDomains} onChange={(event) => set({ domainLabel: event.target.value })} />
                  <div className="min-w-0 flex-1"><AppSelect ariaLabel="Base domain" value={state.domainBaseId === null ? "" : String(state.domainBaseId)} disabled={busy || !baseDomains} options={(baseDomains ?? []).map(({ id, name }) => ({ value: String(id), label: `.${name}` }))} onValueChange={(value) => set({ domainBaseId: Number(value) })} /></div></div>
              </Field>
              <Field label="Leads to" htmlFor="wizard-ingress"><ProjectIngressSelect id="wizard-ingress" projectId={project.id} composeFile={state.composeFile || project.composeFile} refreshKey={`${state.checkedOutBranch}|${state.envFiles.length}`} value={state.ingress} disabled={busy} onValueChange={(ingress) => set({ ingress })} /></Field>
            </div>
            {domain && <SwitchRow title="Serve over HTTPS" hint={state.useSsl && !state.sslReady ? <>Set an email for certificates under <Link className="ext-link" to="/domains/hostnames">Domains</Link> first.</> : "Stackport gets the certificate."} checked={state.useSsl} disabled={busy} onChange={(useSsl) => set({ useSsl })} />}
          </>}
      </section>

      <details className={styles.more} onInvalidCapture={(event) => { event.currentTarget.open = true; }}>
        <summary>Group and labels</summary>
        <form ref={setup.organizationForm} onSubmit={(event) => event.preventDefault()}>
          <ProjectOrganizationFields group={state.groupName} onGroupChange={(groupName) => set({ groupName })} classification={state.classification} onClassificationChange={(classification) => set({ classification })} projects={projects} disabled={busy} />
        </form>
      </details>
    </div>
  );
}
