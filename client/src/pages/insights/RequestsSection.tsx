import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Dialog } from "radix-ui";
import { Clock, Copy, Eye, EyeOff, Filter, Search, X } from "lucide-react";
import type { NginxLogEntry } from "../../api/types";
import { notify } from "../../lib/notify";
import { cn } from "../../lib/utils";
import { AppSelect } from "../../components/AppSelect";
import { Field } from "../../components/ui/field";
import { Switch } from "../../components/ui/switch";
import { Badge } from "../../components/ui/badge";
import { useInsights } from "./InsightsContext";
import { useRequestSample } from "./data";
import { ChartState, CoverageNote, formatClock, formatMs, Notice, TrafficFreshness } from "./shared";
import { displayRequest, flagsFor, LOG_LIMIT, maskIp, RULES, severityVariant, statusColor, trafficDetailsHref } from "./traffic";
import styles from "./Insights.module.scss";

export function HealthCheckToggle() {
  const { hideHealthChecks, setHideHealthChecks } = useInsights();
  return (
    <label className={styles.toggle} title="Leave out StackPort's own health-check requests">
      <Switch size="sm" checked={hideHealthChecks} onCheckedChange={setHideHealthChecks} />
      <span>Hide health checks</span>
    </label>
  );
}

export function MaskIpsButton() {
  const { maskIps, setMaskIps } = useInsights();
  return (
    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMaskIps(!maskIps)} aria-pressed={maskIps} title="Hide the last part of client IPs">
      {maskIps ? <EyeOff size={13} /> : <Eye size={13} />}
      {maskIps ? "IPs masked" : "Mask IPs"}
    </button>
  );
}

/** Full detail for one sampled request with a deliberate reveal before exact filtering. */
export function RequestDetail({ entry, onClose }: { entry: NginxLogEntry; onClose: () => void }) {
  const { maskIps, rules, setRequestedClientIp } = useInsights();
  const [revealed, setRevealed] = useState(false);
  const masked = maskIps && !revealed;
  const display = displayRequest(entry, masked);
  const navigate = useNavigate();
  const flags = flagsFor(entry, rules);
  const raw = `${display.ip} - - [${new Date(entry.time).toISOString()}] "${entry.method} ${display.path} HTTP/1.1" ${entry.status} ${entry.bytes} "-" "${display.ua ?? "-"}" "${display.host ?? "-"}" ${entry.requestTimeMs != null ? (entry.requestTimeMs / 1000).toFixed(3) : "-"}`;
  const rows: Array<[string, React.ReactNode]> = [
    ["Host", display.host ?? "—"],
    ["Client IP", display.ip],
    ["Method", entry.method],
    ["Path", display.path],
    ["Status", <span style={{ color: statusColor(entry.status) }}>{entry.status}</span>],
    ["Request time", formatMs(entry.requestTimeMs)],
    ["Bytes sent", entry.bytes.toLocaleString()],
    ["User-agent", display.ua || "—"],
  ];

  async function copyIp() {
    try {
      await navigator.clipboard.writeText(display.ip);
      notify.success(masked ? "Masked IP copied." : "IP copied.");
    } catch (err) {
      notify.error(err, "Couldn't copy the IP");
    }
  }

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-backdrop">
          <Dialog.Content className="modal-panel" aria-describedby={undefined}>
            <div className={styles.modalHead}>
              <Dialog.Title>Request detail</Dialog.Title>
              <Dialog.Close asChild><button type="button" className={styles.iconBtn} aria-label="Close"><X size={16} /></button></Dialog.Close>
            </div>
            {flags.length > 0 && (
              <div className={styles.flagBanner}>
                <div>Matched rules</div>
                <ul className={styles.ruleMatches}>{flags.map((flag) => (
                  <li key={flag.ruleId}>
                    <Badge variant={severityVariant(flag.sev)}>{flag.label}</Badge>
                    <span>{flag.field}</span>
                    <Link className="ext-link" to={trafficDetailsHref("requests", { rule: flag.ruleId, host: entry.host === display.host ? entry.host : null })} onClick={onClose}>Matching requests</Link>
                  </li>
                ))}</ul>
              </div>
            )}
            <div className={styles.kvList}>
              {rows.map(([k, v]) => (
                <div key={k} className={styles.kvRow}><span>{k}</span><span className="mono">{v}</span></div>
              ))}
            </div>
            <div className={styles.miniTitle} style={{ margin: "12px 0 4px" }}>{masked ? "Masked request summary" : "Request summary"}</div>
            <div className="output-block">{raw}</div>
            {masked && <p className="muted-text mt-3">Reveal the full address to filter by it.</p>}
            <div className={styles.modalActions}>
              {maskIps && (
                <button type="button" className="btn btn-ghost" onClick={() => setRevealed(value => !value)}>
                  {masked ? "Reveal full IP" : "Hide full IP"}
                </button>
              )}
              <button type="button" className="btn btn-ghost" disabled={masked}
                onClick={() => { setRequestedClientIp(entry.ip); onClose(); navigate("/insights/requests"); }}>
                <Search size={13} />Filter by full IP
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => void copyIp()}>
                <Copy size={13} />{masked ? "Copy masked IP" : "Copy IP"}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const STATUS_FILTERS = [
  { value: "all", label: "Any status" },
  { value: "2xx", label: "2xx" },
  { value: "3xx", label: "3xx" },
  { value: "4xx", label: "4xx" },
  { value: "5xx", label: "5xx" },
];

export default function RequestsSection() {
  const { maskIps, rules, hours, periodLabel, requestedClientIp, setRequestedClientIp } = useInsights();
  const [params, setParams] = useSearchParams();
  const host = params.get("host")?.toLowerCase();
  const rule = RULES.find((rule) => rule.id === params.get("rule"));
  const sample = useRequestSample(host);
  const [search, setSearch] = useState("");
  const [clientIp, setClientIp] = useState("");
  const [method, setMethod] = useState("all");
  const [statusClass, setStatusClass] = useState("all");
  const [slowOnly, setSlowOnly] = useState(false);
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [selected, setSelected] = useState<NginxLogEntry | null>(null);

  // Import older links once and keep raw filters out of subsequent navigation.
  useEffect(() => {
    if (!params.has("q") && !params.has("client")) return;
    setSearch(params.get("q") ?? "");
    setClientIp(params.get("client") ?? "");
    const next = new URLSearchParams(params);
    next.delete("q");
    next.delete("client");
    setParams(next, { replace: true });
  }, [params, setParams]);

  useEffect(() => {
    if (!requestedClientIp) return;
    setSearch("");
    setClientIp(requestedClientIp);
    setRequestedClientIp("");
  }, [requestedClientIp, setRequestedClientIp]);

  function clearFilter(filter: "host" | "rule") {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete(filter);
      return next;
    }, { replace: true });
  }

  const methodOptions = useMemo(() => {
    const methods = Array.from(new Set(sample.entries.map((e) => e.method))).sort();
    return [{ value: "all", label: "Any method" }, ...methods.map((m) => ({ value: m, label: m }))];
  }, [sample.entries]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sample.entries
      .map((entry) => ({ entry, flags: flagsFor(entry, rules) }))
      .filter(({ entry: e, flags }) => {
        if (clientIp && e.ip.toLowerCase() !== clientIp.toLowerCase()) return false;
        const display = displayRequest(e, maskIps);
        if (q && !`${display.ip} ${e.method} ${display.path} ${display.host ?? ""} ${display.ua ?? ""}`.toLowerCase().includes(q)) return false;
        if (method !== "all" && e.method !== method) return false;
        if (statusClass !== "all" && `${Math.floor(e.status / 100)}xx` !== statusClass) return false;
        if (slowOnly && (e.requestTimeMs == null || e.requestTimeMs < 1000)) return false;
        if (flaggedOnly && flags.length === 0) return false;
        if (rule && !flags.some((flag) => flag.ruleId === rule.id)) return false;
        return true;
      });
  }, [sample.entries, search, clientIp, method, statusClass, slowOnly, flaggedOnly, rules, rule, maskIps]);

  return (
    <>
      <div className={styles.sectionTools}>
        <HealthCheckToggle />
        <MaskIpsButton />
      </div>

      <div className={styles.toolbar}>
        <div className={styles.searchBox}>
          <Search size={13} />
          <input aria-label="Search sampled requests" placeholder="Search term" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Field label="Method" htmlFor="requests-method"><AppSelect id="requests-method" value={method} onValueChange={setMethod} options={methodOptions} triggerClassName={styles.filterSelect} size="sm" /></Field>
        <Field label="Status" htmlFor="requests-status"><AppSelect id="requests-status" value={statusClass} onValueChange={setStatusClass} options={STATUS_FILTERS} triggerClassName={styles.filterSelect} size="sm" /></Field>
        <button type="button" className={cn("btn btn-sm", slowOnly ? "btn-primary" : "btn-ghost")} onClick={() => setSlowOnly((v) => !v)} aria-pressed={slowOnly}>
          <Clock size={12} />Slow ≥ 1 s
        </button>
        <button type="button" className={cn("btn btn-sm", flaggedOnly ? "btn-primary" : "btn-ghost")} onClick={() => setFlaggedOnly((v) => !v)} aria-pressed={flaggedOnly}>
          <Filter size={12} />Flagged only
        </button>
      </div>

      {(clientIp || rule || host) && <div className="form-actions">
        {clientIp && <button type="button" className="btn btn-ghost btn-sm" aria-label="Clear client IP filter" onClick={() => setClientIp("")}>Client IP {maskIp(clientIp, maskIps)} <X size={12} /></button>}
        {rule && <button type="button" className="btn btn-ghost btn-sm" aria-label="Clear rule filter" onClick={() => clearFilter("rule")}>{rule.label} <X size={12} /></button>}
        {host && <button type="button" className="btn btn-ghost btn-sm max-w-full wrap-anywhere" aria-label="Clear host filter" onClick={() => clearFilter("host")}>{maskIps && (/^[\d.]+$/.test(host) || host.includes(":")) ? maskIp(host.replace(/^\[|\]$/g, ""), true) : host} <X size={12} /></button>}
      </div>}
      {rule && !rules[rule.id] && <Notice>This rule is off. Enable it in Anomalies or clear the rule filter.</Notice>}
      <div className={styles.metaLine}>
        {rows.length.toLocaleString()} of {sample.entries.length.toLocaleString()} requests
        {sample.data?.truncated ? ` · the most recent ${LOG_LIMIT} in this window` : ""}
      </div>
      <CoverageNote coverage={sample.data?.coverage} hours={hours} periodLabel={periodLabel} />
      <TrafficFreshness fetchedAt={sample.fetchedAt} latest={sample.entries[0]?.time} />

      {sample.error || (sample.data && !sample.data.available) ? (
        <Notice tone="bad">{sample.data?.error ?? "Couldn't load the Nginx request sample."}</Notice>
      ) : (
        <div className={styles.logCard}>
          {sample.loading ? (
            <ChartState loading empty={false} emptyText="" height={160}>{null}</ChartState>
          ) : rows.length === 0 ? (
            <div className={styles.emptyText}>No requests match these filters.</div>
          ) : (
            <>
              <div className={cn(styles.logRow, styles.logHead)}>
                <span>Time</span><span>Client</span><span>Method</span><span>Host / path</span><span>Status</span><span className={styles.hideNarrow}>Duration</span><span>Flags</span>
              </div>
              {rows.map(({ entry: e, flags }) => {
                const display = displayRequest(e, maskIps);
                return (
                  <button
                    type="button"
                    key={`${e.time}-${e.ip}-${e.path}-${e.status}`}
                    className={cn(styles.logRow, flags.some((f) => f.sev === "high") && styles.logRowFlagged)}
                    onClick={() => setSelected(e)}
                  >
                    <span className={styles.dim}>{formatClock(e.time)}</span>
                    <span className={cn(styles.trunc, styles.dim)}>{display.ip}</span>
                    <span className={styles.method} data-method={e.method}>{e.method}</span>
                    <span className={styles.trunc}>
                      {display.host && <span className={styles.dim}>{display.host}</span>}
                      {display.path}
                    </span>
                    <span style={{ color: statusColor(e.status) }}>{e.status}</span>
                    <span className={cn(styles.dim, styles.hideNarrow)}>{formatMs(e.requestTimeMs)}</span>
                    <span className={styles.badges}>
                      {flags.slice(0, 2).map((f) => <Badge key={f.label} variant={severityVariant(f.sev)}>{f.label}</Badge>)}
                      {flags.length > 2 && <span className={styles.dim}>+{flags.length - 2}</span>}
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </div>
      )}

      {selected && <RequestDetail entry={selected} onClose={() => setSelected(null)} />}
    </>
  );
}
