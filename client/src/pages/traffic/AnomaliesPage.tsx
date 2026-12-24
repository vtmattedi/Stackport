import { useMemo, useState } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import type { NginxLogEntry } from "../../api/types";
import { Button } from "../../components/ui/button";
import { Panel } from "../../components/ui/panel";
import card from "../overview/Overview.module.scss";
import { SwitchRow } from "../project/settings/parts";
import { useRequestSample } from "./data";
import { RequestPanel, RequestRow } from "./RequestRow";
import { CoverageNote, TrafficUnavailable } from "./shared";
import styles from "./Traffic.module.scss";
import { RULES, trafficDetailsHref } from "./traffic";
import { useTrafficFilters } from "./TrafficContext";

const LISTED = 5;
const plural = (count: number, noun: string) => `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;

/** Traffic > Anomalies: which of the latest requests match a rule, by rule. */
export default function AnomaliesPage() {
  const { rules, setRules, hours, periodLabel } = useTrafficFilters();
  const [params] = useSearchParams();
  const host = params.get("host")?.toLowerCase();
  const sample = useRequestSample(host);
  const [selected, setSelected] = useState<NginxLogEntry | null>(null);
  const [editing, setEditing] = useState(false);
  const on = RULES.filter(({ id }) => rules[id]).length;

  const groups = useMemo(() => RULES.map((rule) => ({ rule, items: sample.flagged.filter(({ flags }) => flags.some(({ ruleId }) => ruleId === rule.id)) }))
    .filter(({ items }) => items.length > 0), [sample.flagged]);

  if (sample.error || sample.data?.available === false) return <TrafficUnavailable reason={sample.data?.error} />;
  const sources = new Set(sample.flagged.map(({ entry }) => entry.ip)).size;
  const checked = sample.entries.length;
  const verdict = sample.loading ? "Reading the latest requests…"
    : checked === 0 ? "Not checked, because there were no requests"
    : on === 0 ? "Not checked, because every rule is off"
    : sample.flagged.length === 0 ? "Nothing unusual"
    : `${plural(sample.flagged.length, "request")} from ${sources === 1 ? "one address" : `${sources} addresses`} stand out`;

  return (
    <>
      <section className={card.card} aria-labelledby="anomalies-heading">
        <header>
          <div className="py-2"><h2 id="anomalies-heading">{verdict}</h2>
            {checked > 0 && <p className={styles.note}>In the latest {plural(checked, "request")}{host && <> to {host}</>}. Most scans of a public server are harmless; an answer of 200 to one of them is worth a look.</p>}</div>
          <Button type="button" variant="outline" onClick={() => setEditing(true)}><SlidersHorizontal size={14} />{on === RULES.length ? "Rules" : `${on} of ${RULES.length} rules`}</Button>
        </header>
      </section>
      {host && <div className={styles.chips}><Button asChild variant="outline" size="sm"><Link to="/traffic/anomalies" aria-label="Clear the hostname filter">{host}<X size={13} /></Link></Button></div>}
      {groups.map(({ rule, items }) => (
        <section key={rule.id} className={card.card} style={{ overflow: "clip" }} aria-labelledby={`rule-${rule.id}`}>
          <header><div><h2 id={`rule-${rule.id}`}>{rule.label}</h2><p className={styles.note}>{rule.desc}</p></div>
            <Link to={trafficDetailsHref("requests", { rule: rule.id, host })}>{items.length > LISTED ? `All ${items.length}` : "In the request list"}</Link></header>
          <div className="border-t border-border">{items.slice(0, LISTED).map(({ entry, flags }, index) => (
            <RequestRow key={`${entry.time}-${index}`} entry={entry} flags={flags.filter(({ ruleId }) => ruleId !== rule.id)} onOpen={() => setSelected(entry)} />
          ))}</div>
        </section>
      ))}
      <CoverageNote coverage={sample.data?.coverage} hours={hours} periodLabel={periodLabel} />
      {selected && <RequestPanel entry={selected} onClose={() => setSelected(null)} />}
      <Panel open={editing} onOpenChange={setEditing} title="Rules" description="What makes a request stand out. Kept in this browser.">
        <div className={styles.rules}>{RULES.map(({ id, label, desc }) => <SwitchRow key={id} title={label} hint={desc} checked={rules[id]} onChange={(value) => setRules((current) => ({ ...current, [id]: value }))} />)}</div>
      </Panel>
    </>
  );
}
