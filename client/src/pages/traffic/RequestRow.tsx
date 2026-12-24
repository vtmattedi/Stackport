import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Copy, Search } from "lucide-react";
import type { NginxLogEntry } from "../../api/types";
import { Button } from "../../components/ui/button";
import { Panel } from "../../components/ui/panel";
import { notify } from "../../lib/notify";
import { formatClock, formatMs } from "./shared";
import styles from "./Traffic.module.scss";
import { displayRequest, flagsFor, RULES, statusColor, type Flag } from "./traffic";
import { useTrafficFilters } from "./TrafficContext";

export function RequestRow({ entry, flags, onOpen }: { entry: NginxLogEntry; flags: Flag[]; onOpen: () => void }) {
  const { maskIps } = useTrafficFilters();
  const shown = displayRequest(entry, maskIps);
  const worst = flags.find(({ sev }) => sev === "high") ?? flags[0];
  return (
    <button type="button" className={styles.request} onClick={onOpen}>
      <span className={styles.dim}>{formatClock(entry.time)}</span>
      <span style={{ color: statusColor(entry.status) }}>{entry.status}</span>
      <span>{entry.method}</span>
      <span className={styles.path}>{shown.host && <small>{shown.host}</small>}{shown.path}</span>
      <span className={styles.flag} data-severity={worst?.sev}>{worst && `${worst.label}${flags.length > 1 ? ` and ${flags.length - 1} more` : ""}`}</span>
      <span className={`${styles.dim} ${styles.client}`}>{shown.ip}</span>
      <span className={`${styles.dim} ${styles.end}`}>{formatMs(entry.requestTimeMs)}</span>
    </button>
  );
}

/** Everything the log kept of one request. A hidden address is shown only on demand. */
export function RequestPanel({ entry, onClose }: { entry: NginxLogEntry; onClose: () => void }) {
  const { maskIps, rules, setRequestedClientIp } = useTrafficFilters();
  const [revealed, setRevealed] = useState(false);
  const navigate = useNavigate();
  const masked = maskIps && !revealed;
  const shown = displayRequest(entry, masked);
  const flags = flagsFor(entry, rules);
  const facts: [string, React.ReactNode][] = [
    ["When", new Date(entry.time).toLocaleString()],
    ["Hostname", shown.host ?? "Not recorded"],
    ["Path", <span className="mono">{shown.path}</span>],
    ["Answer", <span style={{ color: statusColor(entry.status) }}>{entry.status}</span>],
    ["Took", formatMs(entry.requestTimeMs)],
    ["Sent", `${entry.bytes.toLocaleString()} bytes`],
    ["From", <span className="mono">{shown.ip}</span>],
    ["User agent", shown.ua || "None"],
  ];

  async function copy() {
    try { await navigator.clipboard.writeText(shown.ip); notify.success("Address copied."); }
    catch (error) { notify.error(error, "The address could not be copied"); }
  }

  return (
    <Panel open onOpenChange={(open) => { if (!open) onClose(); }} title={`${entry.method} request`} footer={<>
      {maskIps && <Button type="button" variant="ghost" onClick={() => setRevealed(!revealed)}>{masked ? "Show the full address" : "Hide the address"}</Button>}
      <Button type="button" variant="outline" onClick={() => void copy()}><Copy size={14} />Copy address</Button>
      <Button type="button" variant="outline" disabled={masked} onClick={() => { setRequestedClientIp(entry.ip); onClose(); navigate("/traffic/requests"); }}><Search size={14} />All from it</Button>
    </>}>
      <div className="grid gap-6">
        {flags.length > 0 && <ul className="grid gap-2 text-sm">{flags.map((flag) => <li key={flag.ruleId}><strong className={flag.sev === "high" ? "text-destructive" : "text-[var(--warning)]"}>{flag.label}</strong><br />
          <span className="text-[var(--dim)]">{RULES.find(({ id }) => id === flag.ruleId)?.desc}</span></li>)}</ul>}
        <dl className={styles.facts}>{facts.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      </div>
    </Panel>
  );
}
