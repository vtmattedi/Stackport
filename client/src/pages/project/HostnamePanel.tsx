import { useState, type FormEvent } from "react";
import { Loader } from "lucide-react";
import { api } from "../../api/client";
import type { Instance, ManagedDomain, ProjectDomain } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { ProjectIngressSelect } from "../../components/ProjectIngressSelect";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Panel } from "../../components/ui/panel";
import { Hint } from "../../components/ui/text";
import { waitForActionResult } from "../../context/ActionTracker";
import { useSystemActions } from "../../context/SystemContext";
import { HostnameFields, hostnameDraft, hostnameRequest, newHostname } from "./HostnameFields";

/** Saving a hostname may also start a certificate request. */
export type SavedHostname = ProjectDomain & { sslActionId?: string };
export type HostnameTask = { kind: "add" } | { kind: "rename" | "route"; host: ProjectDomain };

/** Adding a hostname, renaming one, or choosing the container it reaches. */
export function HostnamePanel({ task, instance: fixed, choices = [], bases, onClose, onAdded, onRenamed, onRouted }: {
  task: HostnameTask; /** Null lets the person choose, from `choices`. */ instance: Instance | null; choices?: Instance[]; bases: ManagedDomain[]; onClose: () => void;
  onAdded: (created: SavedHostname) => void; onRenamed: (all: ProjectDomain[]) => void; onRouted: (updated: SavedHostname) => void;
}) {
  const { refreshSystem } = useSystemActions();
  const host = task.kind === "add" ? null : task.host;
  const [chosen, setChosen] = useState("");
  const instance = fixed ?? choices.find(({ id }) => String(id) === chosen) ?? null;
  const [draft, setDraft] = useState(() => (host ? hostnameDraft(host) : newHostname(bases)));
  const [target, setTarget] = useState(host?.service && host.containerPort ? `${host.service}:${host.containerPort}` : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; output?: string } | null>(null);
  const names = task.kind !== "route";
  const routes = task.kind !== "rename";
  const ready = !!instance && (!names || !!draft.value.trim()) && (!routes || !!target);

  async function rename(instance: Instance, host: ProjectDomain) {
    const started = await api.renameProjectHostname(instance.id, host.id, { ...hostnameRequest(draft), allowHttp: draft.allowHttp });
    if (!started.started || !started.action) throw new Error(started.error ?? "The rename could not start.");
    const result = await waitForActionResult(started.action.id);
    refreshSystem();
    if (!result.ok) {
      setError({ message: `The new hostname is not ready, so ${host.domain} stays as it was. Its DNS record may not point at this server yet.`, output: result.log });
      return;
    }
    onRenamed(await api.listProjectDomains(instance.id));
    onClose();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || !instance || busy) return;
    setBusy(true);
    setError(null);
    const [service, port] = target.split(":");
    try {
      if (task.kind === "rename") await rename(instance, task.host);
      else if (task.kind === "route") {
        onRouted(await api.setProjectDomainRoute(instance.id, task.host.id, service, Number(port)));
        onClose();
      } else {
        const request = hostnameRequest(draft);
        onAdded("domain" in request
          ? await api.addProjectDomain(instance.id, request.domain, service, Number(port), draft.allowHttp)
          : await api.addManagedProjectDomain(instance.id, { ...request, service, containerPort: Number(port), allowHttp: draft.allowHttp }));
        onClose();
      }
    } catch (failure) {
      setError({ message: failure instanceof Error ? failure.message : "The hostname could not be saved." });
    } finally {
      setBusy(false);
    }
  }

  const title = task.kind === "add" ? "Add a hostname" : task.kind === "rename" ? `Rename ${task.host.domain}` : `Where ${task.host.domain} goes`;
  const action = task.kind === "add" ? "Add hostname" : task.kind === "rename" ? "Rename" : "Save";
  return (
    <Panel open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={title}
      footer={<><Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button type="submit" form="hostname-form" disabled={!ready || busy}>{busy && <Loader size={14} className="spin" />}{busy && task.kind === "rename" ? "Preparing the new hostname" : action}</Button></>}>
      <form id="hostname-form" className="grid gap-5" onSubmit={(event) => void submit(event)}>
        {!fixed && <Field label="Project" htmlFor="hostname-project">
          <AppSelect id="hostname-project" value={chosen} disabled={busy} onValueChange={(value) => { setChosen(value); setTarget(""); }}
            options={[{ value: "", label: "Choose a project", disabled: true }, ...choices.map(({ id, name }) => ({ value: String(id), label: name }))]} />
        </Field>}
        {names && <HostnameFields id="hostname" draft={draft} setDraft={setDraft} bases={bases} disabled={busy} />}
        {routes && instance && <Field label="Goes to" htmlFor="hostname-target" hint="The container and port that answer for it. The list comes from the ports the Compose file exposes.">
          <ProjectIngressSelect key={instance.id} id="hostname-target" projectId={instance.id} composeFile={instance.composeFile} refreshKey={instance.updatedAt} value={target} onValueChange={setTarget} disabled={busy} />
        </Field>}
        {task.kind === "rename" && <Hint>{task.host.domain} keeps answering until the new hostname is ready, then it stops.</Hint>}
        {error && <Alert variant="destructive"><AlertDescription>
          <p>{error.message}</p>
          {error.output && <details><summary className="cursor-pointer">Details</summary><pre className="output-block">{error.output}</pre></details>}
        </AlertDescription></Alert>}
      </form>
    </Panel>
  );
}
