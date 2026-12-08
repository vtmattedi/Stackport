import { ChevronDown, Loader } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import type { ReactNode } from "react";
import type { ActionRecord, CertbotEntry, ProjectDomain, TcpExposure } from "../../api/types";
import { Button } from "../../components/ui/button";
import { Hint } from "../../components/ui/text";
import { formatShortDateTime } from "../../lib/format";
import { cn } from "../../lib/utils";
import styles from "../ProjectDetails.module.scss";

function RecordActions({ label, children }: { label: string; children: ReactNode }) {
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger asChild>
      <Button type="button" variant="outline" size="sm" aria-label={label}>Actions <ChevronDown size={12} /></Button>
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content align="end" sideOffset={5} collisionPadding={12} aria-label={label} className={styles.ingressMenu}>
        {children}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}

function RecordAction({ children, onSelect, disabled, danger }: {
  children: ReactNode; onSelect: () => void; disabled?: boolean; danger?: boolean;
}) {
  return <DropdownMenu.Item onSelect={onSelect} disabled={disabled} className={cn(styles.ingressMenuItem, danger && "text-destructive")}>
    {children}
  </DropdownMenu.Item>;
}

/** One hostname and its own route, reachability, certificate, and actions. */
export function DomainRow({ domain, cert, certRecord, certbotAvailable, reachability, busy, onToggleSsl, onIssue, onCertAction, onRemove, onRename, onEdit }: {
  domain: ProjectDomain;
  cert: CertbotEntry | null;
  certRecord: ActionRecord | null;
  certbotAvailable: boolean;
  reachability: string;
  busy: boolean;
  onToggleSsl: (checked: boolean) => void;
  onIssue: () => void;
  onCertAction: (action: "renew" | "delete") => void;
  onRemove: () => void;
  onRename: () => void;
  onEdit: () => void;
}) {
  const acting = certRecord?.status === "running";
  const needsCert = !cert || cert.status === "missing" || cert.status === "expired";
  const target = domain.service && domain.containerPort ? `${domain.service}:${domain.containerPort}` : null;
  return (
    <article className={styles.ingressRow} aria-label={domain.domain}>
      <div className={styles.ingressRowHead}>
        <strong className="mono wrap-anywhere">{target
          ? <a className="ext-link" href={`${domain.useSsl ? "https" : "http"}://${domain.domain}`} target="_blank" rel="noreferrer">{domain.domain}</a>
          : domain.domain}</strong>
        <div className="form-actions">
          <RecordActions label={`Actions for ${domain.domain}`}>
            <RecordAction onSelect={onEdit} disabled={busy}>{target ? "Edit route" : "Set route"}</RecordAction>
            <RecordAction onSelect={onRename} disabled={busy}>Rename hostname</RecordAction>
            <RecordAction onSelect={() => onToggleSsl(!domain.useSsl)} disabled={busy || acting}>
              {domain.useSsl ? "Allow plain HTTP" : "Require HTTPS"}
            </RecordAction>
            {certbotAvailable && (needsCert
              ? <RecordAction onSelect={onIssue} disabled={busy || acting || !target}>Issue certificate</RecordAction>
              : <RecordAction onSelect={() => onCertAction("renew")} disabled={busy || acting}>Renew certificate</RecordAction>)}
            {cert?.hasCertificate && <RecordAction danger onSelect={() => onCertAction("delete")} disabled={busy || acting}>Remove certificate</RecordAction>}
            <RecordAction danger onSelect={onRemove} disabled={busy || acting}>Remove hostname</RecordAction>
          </RecordActions>
        </div>
      </div>
      <dl className={styles.ingressFacts}>
        <div><dt>Route target</dt><dd className="mono">{target ?? "Choose a service and port"}</dd></div>
        <div><dt>Reachability from Nginx</dt><dd>{reachability}</dd></div>
        <div>
          <dt>Certificate</dt>
          <dd>{acting ? <><Loader size={12} className="spin inline" /> Working…</> : cert ? <>
            <span className={cn(styles.statusPill, cert.status === "valid" ? styles.statusUp : cert.status === "expiring" ? styles.statusUnknown : styles.statusDown)}>{cert.status}</span>
            {cert.expiresAt && <span> · {formatShortDateTime(cert.expiresAt, "")}</span>}
          </> : "No certificate"}</dd>
        </div>
        <div><dt>HTTP mode</dt><dd>{domain.useSsl ? "HTTPS required" : "Plain HTTP allowed"}</dd></div>
      </dl>
      {certRecord?.ok === false && <Hint role="alert">Certificate operation failed. Check public DNS and review the output.</Hint>}
      {certRecord?.log && <details>
        <summary className="cursor-pointer text-sm">Certificate output</summary>
        <pre className="output-block">{certRecord.log}</pre>
      </details>}
    </article>
  );
}

export function TcpExposureRow({ exposure, busy, onRemove, onEdit, onRetry }: {
  exposure: TcpExposure; busy: boolean; onRemove: () => void; onEdit: () => void; onRetry: () => void;
}) {
  const status = exposure.lastError || exposure.listener === "unavailable" ? "Listener unavailable"
    : exposure.listener === "bound" ? "Listener bound" : "Listener status unknown";
  return (
    <article className={styles.ingressRow} aria-label={`TCP port ${exposure.publicPort}`}>
      <div className={styles.ingressRowHead}>
        <strong>VPS port <span className="mono">{exposure.publicPort}</span></strong>
        <div className="form-actions">
          <RecordActions label={`Actions for TCP port ${exposure.publicPort}`}>
            <RecordAction onSelect={onEdit} disabled={busy}>Edit forward</RecordAction>
            {(exposure.lastError || exposure.listener === "unavailable") && <RecordAction onSelect={onRetry} disabled={busy}>Retry listener</RecordAction>}
            <RecordAction danger onSelect={onRemove} disabled={busy}>Remove forward</RecordAction>
          </RecordActions>
        </div>
      </div>
      <dl className={styles.ingressFacts}>
        <div><dt>Internal target</dt><dd className="mono">{exposure.service}:{exposure.containerPort}</dd></div>
        <div><dt>Protocol</dt><dd>{!exposure.proxyProtocol || exposure.proxyProtocol === "off" ? "Plain TCP" : `PROXY protocol ${exposure.proxyProtocol}`}</dd></div>
        <div><dt>Listener</dt><dd>{status}</dd></div>
        {exposure.backendReachable !== undefined && <div><dt>Backend</dt><dd>{exposure.backendReachable ? "Reachable" : "Unreachable"}</dd></div>}
        {exposure.proxyAddress && <div><dt>Proxy address</dt><dd>{exposure.proxyAddress} · backend trust unverified</dd></div>}
      </dl>
      {exposure.lastError && <Hint role="alert">{exposure.lastError}</Hint>}
    </article>
  );
}
