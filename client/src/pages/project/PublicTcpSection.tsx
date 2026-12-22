import { useState } from "react";
import { AlertTriangle, Loader, Network, Plus } from "lucide-react";
import { api } from "../../api/client";
import type { Instance, ProxyProtocol, TcpExposure } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { useConfirm } from "../../components/ConfirmDialog";
import { NumberInput } from "../../components/NumberInput";
import { ProjectIngressSelect } from "../../components/ProjectIngressSelect";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Stack } from "../../components/ui/stack";
import { Hint } from "../../components/ui/text";
import { TcpExposureRow } from "./IngressRows";
import { useProjectTcpExposures } from "./useProjectData";

const PROTOCOLS = [
  { value: "off", label: "Plain TCP" },
  { value: "v1", label: "PROXY protocol v1" },
  { value: "v2", label: "PROXY protocol v2" },
];

export function PublicTcpSection({ project }: { project: Instance }) {
  const confirm = useConfirm();
  const [exposures, setExposures, loading, queryError] = useProjectTcpExposures(project.id, true);
  const [publicPort, setPublicPort] = useState<number | null>(null);
  const [target, setTarget] = useState("");
  const [protocol, setProtocol] = useState<ProxyProtocol>("off");
  const [editing, setEditing] = useState<TcpExposure | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const validPort = publicPort !== null && Number.isInteger(publicPort) && publicPort >= 1 && publicPort <= 65535;

  function clearForm() {
    setEditing(null);
    setPublicPort(null);
    setTarget("");
    setProtocol("off");
    setError("");
  }

  async function save() {
    if (!validPort || !target || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const [service, port] = target.split(":");
      const saved = editing
        ? await api.updateTcpExposure(project.id, editing.id, service, Number(port), protocol)
        : await api.addTcpExposure(project.id, publicPort, service, Number(port), protocol);
      setExposures((current) => [...current.filter((item) => item.id !== saved.id), saved].sort((a, b) => a.publicPort - b.publicPort));
      clearForm();
      setMessage(editing ? `TCP port ${saved.publicPort} updated.` : `TCP port ${saved.publicPort} added.`);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save TCP forwarding.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(exposure: TcpExposure) {
    if (busy || !(await confirm({
      title: `Remove public TCP port ${exposure.publicPort}?`,
      description: `Stops traffic through this listener to ${exposure.service}:${exposure.containerPort}.`,
      confirmLabel: "Remove",
      destructive: true,
    }))) return;
    try {
      setBusy(true);
      await api.removeTcpExposure(project.id, exposure.id);
      setExposures((current) => current.filter((item) => item.id !== exposure.id));
      if (exposure.id === editing?.id) clearForm();
      setMessage(`TCP port ${exposure.publicPort} removed.`);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not remove the listener.");
    } finally {
      setBusy(false);
    }
  }

  async function retry(exposure: TcpExposure) {
    setBusy(true);
    setError("");
    try {
      await api.retryTcpExposure(project.id, exposure.id);
      setExposures(await api.listTcpExposures(project.id));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not retry the listener.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-labelledby="public-tcp-heading">
      <h2 id="public-tcp-heading" className="card-title"><Network size={14} />Public TCP</h2>
      <Stack gap={4}>
        <Alert><AlertTriangle size={15} /><AlertDescription>These listeners forward TCP traffic from the VPS to a Compose service. The service is responsible for authentication and TLS.</AlertDescription></Alert>
        {loading ? <Hint role="status">Loading TCP forwards…</Hint> :
          queryError ? <Alert variant="destructive"><AlertDescription>{queryError.message}</AlertDescription></Alert> :
          exposures.length === 0 ? <Hint>No public TCP forwards yet.</Hint> : (
            <Stack gap={2}>{exposures.map((exposure) => (
              <TcpExposureRow key={exposure.id} exposure={exposure} busy={busy}
                onRemove={() => void remove(exposure)} onRetry={() => void retry(exposure)}
                onEdit={() => {
                  setEditing(exposure);
                  setPublicPort(exposure.publicPort);
                  setTarget(`${exposure.service}:${exposure.containerPort}`);
                  setProtocol(exposure.proxyProtocol ?? "off");
                  setError("");
                  setMessage("");
                  window.requestAnimationFrame(() => document.getElementById("tcp-target")?.focus());
                }} />
            ))}</Stack>
          )}
        <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <h3 className="text-sm font-semibold">{editing ? `Edit port ${editing.publicPort}` : "Add a TCP forward"}</h3>
          <div className="form-fields">
            <Field label="Public port on the VPS" htmlFor="tcp-public-port"
              hint={editing ? "Remove and add a forward to change its public port." : "Clients connect to this port on the VPS address."}>
              <NumberInput id="tcp-public-port" min={1} max={65535} value={publicPort} onValueChange={setPublicPort} disabled={!!editing || busy} />
            </Field>
            <Field label="Compose service and container port" htmlFor="tcp-target" hint="Select the internal destination for this connection.">
              <ProjectIngressSelect id="tcp-target" projectId={project.id} composeFile={project.composeFile} refreshKey={project.updatedAt}
                value={target} onValueChange={setTarget} disabled={busy} />
            </Field>
            <Field label="Connection protocol" htmlFor="tcp-protocol">
              <AppSelect id="tcp-protocol" options={PROTOCOLS} value={protocol} disabled={busy} onValueChange={(value) => setProtocol(value as ProxyProtocol)} />
            </Field>
          </div>
          <Hint>{protocol === "off"
            ? "Plain TCP forwards the byte stream. The backend sees the proxy as the peer."
            : "PROXY protocol includes the original client address. Use isolated ingress and a backend configured for the selected version. Restrict it to the assigned proxy address. Mode changes may interrupt connections."}</Hint>
          <div className="form-actions">
            <Button type="submit" disabled={busy || !validPort || !target}>
              {busy ? <Loader size={13} className="spin" /> : !editing ? <Plus size={13} /> : null}
              {editing ? "Save TCP forward" : "Add TCP forward"}
            </Button>
            {editing && <Button type="button" variant="outline" disabled={busy} onClick={clearForm}>Cancel edit</Button>}
          </div>
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          {message && <Hint role="status">{message}</Hint>}
        </form>
      </Stack>
    </section>
  );
}
