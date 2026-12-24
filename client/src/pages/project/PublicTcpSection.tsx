import { useState, type FormEvent } from "react";
import { Ellipsis, Loader, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { api } from "../../api/client";
import type { ProxyProtocol, TcpExposure } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { useConfirm } from "../../components/ConfirmDialog";
import { NumberInput } from "../../components/NumberInput";
import { ProjectIngressSelect } from "../../components/ProjectIngressSelect";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Menu, MenuItem } from "../../components/ui/menu";
import { Panel } from "../../components/ui/panel";
import { Hint } from "../../components/ui/text";
import { notify } from "../../lib/notify";
import { useProjectPage } from "./ProjectContext";
import { useProjectTcpExposures } from "./useProjectData";
import styles from "./Ingress.module.scss";

const PROTOCOLS = [
  { value: "off", label: "No, plain TCP" },
  { value: "v1", label: "Yes, PROXY protocol v1" },
  { value: "v2", label: "Yes, PROXY protocol v2" },
];

/** Server ports passed straight to a container. */
export function PublicTcpSection() {
  const { instance } = useProjectPage();
  const confirm = useConfirm();
  const [ports, setPorts, loading, failed] = useProjectTcpExposures(instance.id, true);
  const [editing, setEditing] = useState<TcpExposure | "new" | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<unknown>, failure: string) {
    setBusy(true);
    try { await work(); } catch (error) { notify.error(error, failure); } finally { setBusy(false); }
  }

  async function close(port: TcpExposure) {
    if (!(await confirm({ title: `Close port ${port.publicPort}?`, description: `Nothing outside this server reaches ${port.service}:${port.containerPort} through it any more.`, confirmLabel: "Close the port", destructive: true }))) return;
    await run(async () => {
      await api.removeTcpExposure(instance.id, port.id);
      setPorts((current) => current.filter((item) => item.id !== port.id));
      notify.success(`Port ${port.publicPort} closed.`);
    }, "The port could not be closed");
  }

  const retry = (port: TcpExposure) => run(async () => {
    await api.retryTcpExposure(instance.id, port.id);
    setPorts(await api.listTcpExposures(instance.id));
  }, "The port could not be opened");

  return (
    <section className={styles.card} aria-labelledby="ports-heading">
      <header>
        <div><h2 id="ports-heading">Public TCP ports</h2>{(ports.length > 0 || failed) && <p>Open to the whole internet. The service itself has to check who connects.</p>}</div>
        <span className={styles.tools}><Button type="button" variant="outline" onClick={() => setEditing("new")}><Plus size={14} />Open a port</Button></span>
      </header>
      {failed ? <p className={styles.notice} role="alert">{failed.message}</p>
        : loading ? <p className={styles.empty}>Loading</p>
        : ports.length === 0 ? <p className={styles.empty}>None open. Use this for databases or MQTT, not for websites.</p>
        : <ul>{ports.map((port) => {
          const wrong = !!port.lastError || port.listener === "unavailable";
          return (
            <li key={port.id} className={styles.row}>
              <span className={styles.name}><strong className="mono">{port.publicPort}</strong></span>
              <span className={styles.fact}><span className="mono">{port.service}:{port.containerPort}</span>
                {port.backendReachable !== undefined && <small data-tone={port.backendReachable ? "ok" : "bad"}>{port.backendReachable ? "It answers" : "It does not answer"}</small>}</span>
              <span className={styles.fact}><span data-tone={wrong ? "bad" : port.listener === "bound" ? "ok" : "idle"}>{wrong ? "Could not be opened" : port.listener === "bound" ? "Open" : "Not checked"}</span>
                {port.proxyProtocol && port.proxyProtocol !== "off" && <small>PROXY protocol {port.proxyProtocol}{port.proxyAddress ? ` from ${port.proxyAddress}` : ""}</small>}</span>
              <span className={styles.menu}><Menu label={`Actions for port ${port.publicPort}`} trigger={<Button type="button" variant="ghost" size="icon" aria-label={`Actions for port ${port.publicPort}`} disabled={busy}><Ellipsis size={16} /></Button>}>
                <MenuItem onSelect={() => setEditing(port)}><Pencil />Change where it goes</MenuItem>
                {wrong && <MenuItem onSelect={() => void retry(port)}><RefreshCw />Try to open it again</MenuItem>}
                <MenuItem danger onSelect={() => void close(port)}><Trash2 />Close the port</MenuItem>
              </Menu></span>
              {port.lastError && <p className={styles.output} role="alert">{port.lastError}</p>}
            </li>
          );
        })}</ul>}
      {editing && <PortPanel port={editing === "new" ? null : editing} onClose={() => setEditing(null)}
        onSaved={(saved) => setPorts((current) => [...current.filter((item) => item.id !== saved.id), saved].sort((a, b) => a.publicPort - b.publicPort))} />}
    </section>
  );
}

function PortPanel({ port, onClose, onSaved }: { port: TcpExposure | null; onClose: () => void; onSaved: (saved: TcpExposure) => void }) {
  const { instance } = useProjectPage();
  const [publicPort, setPublicPort] = useState<number | null>(port?.publicPort ?? null);
  const [target, setTarget] = useState(port ? `${port.service}:${port.containerPort}` : "");
  const [protocol, setProtocol] = useState<ProxyProtocol>(port?.proxyProtocol ?? "off");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const valid = publicPort !== null && Number.isInteger(publicPort) && publicPort >= 1 && publicPort <= 65535 && !!target;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    const [service, containerPort] = target.split(":");
    try {
      onSaved(port ? await api.updateTcpExposure(instance.id, port.id, service, Number(containerPort), protocol)
        : await api.addTcpExposure(instance.id, publicPort, service, Number(containerPort), protocol));
      notify.success(port ? `Port ${publicPort} updated.` : `Port ${publicPort} is open.`);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The port could not be saved.");
      setBusy(false);
    }
  }

  return (
    <Panel open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={port ? `Port ${port.publicPort}` : "Open a port"}
      footer={<><Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" form="port-form" disabled={!valid || busy}>{busy && <Loader size={14} className="spin" />}{port ? "Save" : "Open the port"}</Button></>}>
      <form id="port-form" className="grid gap-5" onSubmit={(event) => void save(event)}>
        <Hint>Anyone on the internet can connect to it. Sign-in and encryption are up to the service behind it.</Hint>
        <Field label="Port on this server" htmlFor="tcp-public-port" hint={port ? "To use another port, open that one and close this." : "The one clients connect to, such as 5432."}>
          <NumberInput id="tcp-public-port" min={1} max={65535} value={publicPort} onValueChange={setPublicPort} disabled={!!port || busy} />
        </Field>
        <Field label="Goes to" htmlFor="tcp-target" hint="The container and port that answer.">
          <ProjectIngressSelect id="tcp-target" projectId={instance.id} composeFile={instance.composeFile} refreshKey={instance.updatedAt} value={target} onValueChange={setTarget} disabled={busy} />
        </Field>
        <Field label="Tell the service each client's address" htmlFor="tcp-protocol"
          hint={protocol === "off" ? "The service sees every connection coming from the proxy." : "The service has to expect this version, and should accept it only from the proxy's address. Changing it may drop open connections."}>
          <AppSelect id="tcp-protocol" options={PROTOCOLS} value={protocol} disabled={busy} onValueChange={(value) => setProtocol(value as ProxyProtocol)} />
        </Field>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      </form>
    </Panel>
  );
}
