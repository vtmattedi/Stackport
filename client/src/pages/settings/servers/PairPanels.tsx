import { useState, type FormEvent } from "react";
import { Copy, Loader } from "lucide-react";
import { api } from "../../../api/client";
import type { PairingCodeResult, PeerGrant, PeersOverview } from "../../../api/types";
import { AppSelect } from "../../../components/AppSelect";
import { useConfirm } from "../../../components/ConfirmDialog";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Panel } from "../../../components/ui/panel";
import { copyText } from "../../../lib/copy";
import { notify } from "../../../lib/notify";
import { SwitchRow } from "../../project/settings/parts";
import parts from "../parts.module.scss";
import { GRANT_INFO, STRONG_GRANTS, grantList, withImplied } from "./grants";

const TTL = [{ value: "10", label: "10 minutes" }, { value: "30", label: "30 minutes" }, { value: "60", label: "1 hour" }];
const isIpHost = (host: string): boolean => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");

/** Adds a server this one controls, with the code that server made. */
export function ControlPanel({ onClose, onPaired }: { onClose: () => void; onPaired: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function pair(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { name } = await api.registerPeer(code.trim());
      notify.success(`Connected to ${name}.`);
      onPaired();
      onClose();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "The servers were not paired."); setBusy(false); }
  }
  return (
    <Panel open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Add a server"
      footer={<div className={parts.footer}><Button type="submit" form="pair-form" disabled={busy || !code.trim().startsWith("spp1.")}>{busy && <Loader size={14} className="spin" />}Connect</Button></div>}>
      <form id="pair-form" className={parts.form} onSubmit={(event) => void pair(event)}>
        <ol className="grid list-decimal gap-2 pl-5 text-[15px]">
          <li>Open Stackport on the other server.</li>
          <li>Go to Settings, Paired servers, and choose <strong>Give access</strong>.</li>
          <li>Paste the code it shows here.</li>
        </ol>
        <Field label="Code" htmlFor="peer-code" error={error || undefined}><Input id="peer-code" value={code} placeholder="spp1.…" className="font-mono text-sm" autoComplete="off" spellCheck={false} disabled={busy} onChange={(event) => setCode(event.target.value)} /></Field>
      </form>
    </Panel>
  );
}

/** Makes the code that lets another server control this one. */
export function GrantPanel({ overview, onClose }: { overview: PeersOverview; onClose: () => void }) {
  const confirm = useConfirm();
  const { hostname, origin } = window.location;
  const [picked, setPicked] = useState<PeerGrant[]>(["projects:read", "host:read"]);
  const [ttl, setTtl] = useState("30");
  const [endpoint, setEndpoint] = useState(origin);
  const [fingerprint, setFingerprint] = useState(overview.selfSignedFingerprint && isIpHost(hostname) ? overview.selfSignedFingerprint : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [issued, setIssued] = useState<PairingCodeResult | null>(null);
  const grants = withImplied(picked, overview.grantImplications).filter((grant) => overview.grantsAvailable.includes(grant));

  async function issue(event: FormEvent) {
    event.preventDefault();
    const strong = grants.filter((grant) => STRONG_GRANTS.includes(grant));
    if (strong.length > 0 && !(await confirm({ title: "Give this much access?", description: `Whoever uses the code first can: ${grantList(strong).toLowerCase()}. This lasts until you end it. Send the code only in a way you trust.`, confirmLabel: "Make the code", destructive: true }))) return;
    setBusy(true);
    setError("");
    try { setIssued(await api.issuePairingCode({ endpoint: endpoint.trim(), fingerprint: fingerprint.trim() || null, grants, ttlMinutes: Number(ttl) })); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The code was not made."); }
    finally { setBusy(false); }
  }
  if (issued) return (
    <Panel open onOpenChange={(open) => { if (!open) onClose(); }} title="Copy the code now" description={`It works once, until ${new Date(issued.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, and is not shown again.`}
      footer={<div className={parts.footer}><Button type="button" variant="outline" onClick={onClose}>Done</Button><Button type="button" onClick={() => void copyText(issued.code, "Code")}><Copy size={14} />Copy</Button></div>}>
      <div className="grid gap-4"><code className={`${parts.snippet} block select-all break-all`}>{issued.code}</code>
        <p className="text-[15px]">On the other server, open Settings, Paired servers, choose <strong>Add a server</strong> and paste it.</p>
        <p className="text-sm text-[var(--dim)]">It gives: {grantList(issued.grants)}.</p></div>
    </Panel>
  );
  return (
    <Panel open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Give another server access" description="Choose what it may do here. You get a code to paste there."
      footer={<div className={parts.footer}><Button type="submit" form="grant-form" disabled={busy || grants.length === 0 || !endpoint.trim()}>{busy && <Loader size={14} className="spin" />}Make the code</Button></div>}>
      <form id="grant-form" className={parts.form} onSubmit={(event) => void issue(event)}>
        <div className="grid gap-4">{overview.grantsAvailable.map((grant) => {
          const implied = grants.includes(grant) && !picked.includes(grant);
          return <SwitchRow key={grant} title={GRANT_INFO[grant]?.label ?? grant} hint={implied ? "Needed by another choice." : GRANT_INFO[grant]?.hint} checked={grants.includes(grant)} disabled={implied || busy} onChange={(on) => setPicked(on ? [...picked, grant] : picked.filter((entry) => entry !== grant))} />;
        })}</div>
        <Field label="Address of this server" htmlFor="peer-endpoint" hint="The other server must be able to reach it." error={endpoint.trim().startsWith("http://") && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(endpoint.trim()) ? "Use an https address." : undefined}><Input id="peer-endpoint" value={endpoint} required className="font-mono text-sm" onChange={(event) => setEndpoint(event.target.value)} /></Field>
        <Field label="The code works for" htmlFor="peer-code-ttl"><AppSelect id="peer-code-ttl" value={ttl} onValueChange={setTtl} options={TTL} /></Field>
        <details open={!!fingerprint}><summary className="cursor-pointer text-sm text-[var(--dim)]">This server has a self-signed certificate</summary>
          <Field className="mt-3" label="Certificate fingerprint" htmlFor="peer-fingerprint" optional hint="The other server then accepts only this certificate."><Input id="peer-fingerprint" value={fingerprint} className="font-mono text-sm" spellCheck={false} onChange={(event) => setFingerprint(event.target.value)} /></Field></details>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </form>
    </Panel>
  );
}
