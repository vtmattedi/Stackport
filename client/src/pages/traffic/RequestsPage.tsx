import { useEffect, useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import type { NginxLogEntry } from "../../api/types";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Segmented } from "../../components/ui/segmented";
import card from "../overview/Overview.module.scss";
import listStyles from "../projects/ProjectList.module.scss";
import { useRequestSample } from "./data";
import { RequestPanel, RequestRow } from "./RequestRow";
import { CoverageNote, TrafficUnavailable } from "./shared";
import styles from "./Traffic.module.scss";
import { displayRequest, flagsFor, LOG_LIMIT, maskIp, RULES } from "./traffic";
import { useTrafficFilters } from "./TrafficContext";

const PAGE = 100;
const SLOW_MS = 1000;
const SHOW = [
  { value: "all", label: "All" }, { value: "5xx", label: "Server errors" }, { value: "4xx", label: "Refused" }, { value: "slow", label: "Over 1 s" }, { value: "flagged", label: "Flagged" },
] as const;
type Show = (typeof SHOW)[number]["value"];

/** Traffic > Requests: the latest requests, one line each. */
export default function RequestsPage() {
  const { maskIps, rules, hours, periodLabel, requestedClientIp, setRequestedClientIp } = useTrafficFilters();
  const [params, setParams] = useSearchParams();
  const host = params.get("host")?.toLowerCase();
  const rule = RULES.find(({ id }) => id === params.get("rule"));
  const sample = useRequestSample(host);
  const [search, setSearch] = useState("");
  const [client, setClient] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [listed, setListed] = useState(PAGE);
  const [selected, setSelected] = useState<NginxLogEntry | null>(null);

  // Older links carry an address or a search; they are read once and left out of the address bar after that.
  useEffect(() => {
    if (!params.has("q") && !params.has("client")) return;
    setSearch(params.get("q") ?? "");
    setClient(params.get("client") ?? "");
    const next = new URLSearchParams(params);
    next.delete("q");
    next.delete("client");
    setParams(next, { replace: true });
  }, [params, setParams]);

  useEffect(() => {
    if (!requestedClientIp) return;
    setSearch("");
    setShow("all");
    setClient(requestedClientIp);
    setRequestedClientIp("");
  }, [requestedClientIp, setRequestedClientIp]);

  const drop = (name: "host" | "rule") => setParams((current) => { const next = new URLSearchParams(current); next.delete(name); return next; }, { replace: true });

  const rows = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return sample.entries.map((entry) => ({ entry, flags: flagsFor(entry, rules) })).filter(({ entry, flags }) => {
      if (client && entry.ip.toLowerCase() !== client.toLowerCase()) return false;
      if (rule && !flags.some(({ ruleId }) => ruleId === rule.id)) return false;
      if (show === "slow" ? (entry.requestTimeMs ?? 0) < SLOW_MS : show === "flagged" ? !flags.length : show !== "all" && `${Math.floor(entry.status / 100)}xx` !== show) return false;
      const shown = displayRequest(entry, maskIps);
      const text = `${shown.ip} ${entry.method} ${entry.status} ${shown.path} ${shown.host ?? ""} ${shown.ua ?? ""}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [sample.entries, search, client, show, rules, rule, maskIps]);

  if (sample.error || sample.data?.available === false) return <TrafficUnavailable reason={sample.data?.error} />;
  const hostLabel = host && maskIps && (/^[\d.]+$/.test(host) || host.includes(":")) ? maskIp(host.replace(/^\[|\]$/g, ""), true) : host;
  return (
    <>
      <div className={listStyles.toolbar} style={{ marginBottom: 0 }}>
        <div className={listStyles.search}><Search size={15} aria-hidden="true" /><Input type="search" aria-label="Search requests" placeholder="Search path, address or client" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
        <Segmented label="Show" value={show} options={SHOW} onChange={setShow} />
      </div>
      {(client || rule || host) && <div className={styles.chips}>
        {host && <Button type="button" variant="outline" size="sm" className="max-w-full wrap-anywhere" aria-label="Clear the hostname filter" onClick={() => drop("host")}>{hostLabel}<X size={13} /></Button>}
        {client && <Button type="button" variant="outline" size="sm" aria-label="Clear the address filter" onClick={() => setClient("")}>From {maskIp(client, maskIps)}<X size={13} /></Button>}
        {rule && <Button type="button" variant="outline" size="sm" aria-label="Clear the rule filter" onClick={() => drop("rule")}>{rule.label}{!rules[rule.id] && " (rule is off)"}<X size={13} /></Button>}
      </div>}
      <section className={card.card} style={{ overflow: "clip" }} aria-label="Requests">
        {rows.length === 0 ? <p className={styles.empty}>{sample.loading ? "Loading…" : sample.entries.length ? "No request matches." : `No requests in the last ${periodLabel}.`}</p>
          : rows.slice(0, listed).map(({ entry, flags }, index) => <RequestRow key={`${entry.time}-${entry.ip}-${index}`} entry={entry} flags={flags} onOpen={() => setSelected(entry)} />)}
      </section>
      {rows.length > listed && <Button type="button" variant="outline" className="self-center" onClick={() => setListed(listed + PAGE)}>Show more</Button>}
      <p className={styles.note} role="status">{rows.length.toLocaleString()} of {sample.entries.length.toLocaleString()} requests{sample.data?.truncated ? `. Only the latest ${LOG_LIMIT} are listed.` : "."}</p>
      <CoverageNote coverage={sample.data?.coverage} hours={hours} periodLabel={periodLabel} />
      {selected && <RequestPanel entry={selected} onClose={() => setSelected(null)} />}
    </>
  );
}
