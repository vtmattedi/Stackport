import { Loader, Lock, RefreshCw, Trash2 } from "lucide-react";
import type { ActionRecord, CertbotEntry, ProjectDomain, TcpExposure } from "../../api/types";
import { Button } from "../../components/ui/button";
import { Switch } from "../../components/ui/switch";
import { formatShortDateTime } from "../../lib/format";
import { cn } from "../../lib/utils";
import styles from "../ProjectDetails.module.scss";

/** One routed domain: where it points, its certificate, SSL toggle and cert actions. */
export function DomainRow({ domain, cert, certRecord, certbotAvailable, onToggleSsl, onIssue, onCertAction, onRemove, onRename }: {
  domain: ProjectDomain;
  cert: CertbotEntry | null;
  certRecord: ActionRecord | null;
  certbotAvailable: boolean;
  onToggleSsl: (checked: boolean) => void;
  onIssue: () => void;
  onCertAction: (action: "renew" | "delete") => void;
  onRemove: () => void;
  /** Shown for a hostname on a managed domain. */
  onRename?: () => void;
}) {
  const acting = certRecord?.status === "running";
  const needsCert = !cert || cert.status === "missing" || cert.status === "expired";
  return (
    <div className={styles.ingressRow}>
      <div className={styles.ingressRowHead}>
        <span className="mono">{domain.domain}</span>
        <span className={cn("mono", styles.ingressTarget)}>
          {domain.service ? `→ ${domain.service}:${domain.containerPort}` : "not routed"}
        </span>
        {cert ? (
          <span className={cn(styles.statusPill,
            cert.status === "valid" ? styles.statusUp : cert.status === "expiring" ? styles.statusUnknown : styles.statusDown)}>
            {cert.status}
            {cert.expiresAt && ` · ${formatShortDateTime(cert.expiresAt, "")}`}
          </span>
        ) : (
          <span className={cn(styles.statusPill, styles.statusDown)}>no cert</span>
        )}
        <label className={styles.sslToggle}>
          <Switch checked={!domain.useSsl} onCheckedChange={(allowHttp) => onToggleSsl(!allowHttp)} />
          <span>Allow non-secure HTTP</span>
        </label>
      </div>
      <div className="row-actions">
        {certbotAvailable && needsCert ? (
          <Button type="button" size="xs" onClick={onIssue} disabled={acting}>
            {acting ? <Loader size={12} className="spin" /> : <Lock size={12} />}
            Issue cert
          </Button>
        ) : certbotAvailable && (
          <Button type="button" variant="outline" size="xs" onClick={() => onCertAction("renew")} disabled={acting}>
            {acting ? <Loader size={12} className="spin" /> : <RefreshCw size={12} />}
            Renew
          </Button>
        )}
        {cert && (
          <Button type="button" variant="outline" size="xs" className={styles.dangerAction} onClick={() => onCertAction("delete")} disabled={acting}>
            <Trash2 size={12} />
            Remove cert
          </Button>
        )}
        {onRename && (
          <Button type="button" variant="outline" size="xs" onClick={onRename}>
            Rename
          </Button>
        )}
        <Button type="button" variant="outline" size="xs" className={styles.dangerAction} onClick={onRemove}>
          <Trash2 size={12} />
          Remove domain
        </Button>
      </div>
      {certRecord?.log && <pre className="output-block">{certRecord.log}</pre>}
    </div>
  );
}

/** One public TCP port passed through to a compose service. */
export function TcpExposureRow({ exposure, onRemove, onEdit, onRetry }: { exposure: TcpExposure; onRemove: () => void; onEdit: () => void; onRetry: () => void }) {
  return (
    <div className={styles.ingressRow}>
      <div className={styles.ingressRowHead}>
        <span className="mono">:{exposure.publicPort}</span>
        <span className={cn("mono", styles.ingressTarget)}>→ {exposure.service}:{exposure.containerPort}</span>
        {exposure.proxyAddress && <span className="mono">PROXY {exposure.proxyProtocol} · {exposure.proxyAddress} · backend trust unverified</span>}
        {exposure.lastError
          ? <span className={cn(styles.statusPill, styles.statusDown)} title={exposure.lastError}>error</span>
          : <span className={cn(styles.statusPill, exposure.listener === "unavailable" ? styles.statusDown : styles.statusUp)}>{exposure.listener ?? "configured"}</span>}
        {exposure.backendReachable !== undefined && <span>{exposure.backendReachable ? "Backend reachable" : "Backend unavailable"}</span>}
        {(exposure.lastError || exposure.listener === "unavailable") && <Button type="button" variant="outline" size="xs" onClick={onRetry}>Retry</Button>}
        <Button type="button" variant="outline" size="xs" className={styles.pushRight} onClick={onEdit}>Edit</Button>
        <Button type="button" variant="outline" size="xs" className={styles.dangerAction} onClick={onRemove}>
          <Trash2 size={12} /> Remove
        </Button>
      </div>
      {exposure.lastError && <div className={styles.inlineError}>{exposure.lastError}</div>}
    </div>
  );
}
