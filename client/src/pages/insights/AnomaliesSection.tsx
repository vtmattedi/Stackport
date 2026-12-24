import { useMemo, useState } from "react";
import { Button } from "../../components/ui/button";
import { Link, useSearchParams } from "react-router-dom";
import { ShieldAlert, SlidersHorizontal, X } from "lucide-react";
import type { NginxLogEntry } from "../../api/types";
import { cn } from "../../lib/utils";
import { Badge } from "../../components/ui/badge";
import { Switch } from "../../components/ui/switch";
import { ExpandableCard } from "../../components/ExpandableCard";
import { useInsights } from "./InsightsContext";
import { useRequestSample } from "./data";
import { ChartState, CoverageNote, formatClock, Notice, Panel, StatRow, StatTile, TrafficFreshness } from "./shared";
import { displayRequest, LOG_LIMIT, RULES, severityVariant, statusColor, trafficDetailsHref, type Flag, type RuleId } from "./traffic";
import { HealthCheckToggle, MaskIpsButton, RequestDetail } from "./RequestsSection";
import styles from "./Insights.module.scss";

const SEV_CLASS = { high: styles.sevHigh, med: styles.sevMed, low: styles.sevLow } as const;

export default function AnomaliesSection() {
  const { maskIps, rules, setRules, hours, periodLabel } = useInsights();
  const [params] = useSearchParams();
  const host = params.get("host")?.toLowerCase();
  const sample = useRequestSample(host);
  const [selected, setSelected] = useState<NginxLogEntry | null>(null);
  const [showRules, setShowRules] = useState(false);

  const groups = useMemo(() => {
    const map = new Map<RuleId, Array<{ entry: NginxLogEntry; flag: Flag }>>();
    for (const { entry, flags } of sample.flagged) {
      for (const f of flags) {
        const list = map.get(f.ruleId) ?? [];
        list.push({ entry, flag: f });
        map.set(f.ruleId, list);
      }
    }
    return RULES.filter((r) => rules[r.id] && map.has(r.id))
      .map((r) => ({ rule: r, items: map.get(r.id) ?? [] }))
      .sort((a, b) => b.items.length - a.items.length);
  }, [sample.flagged, rules]);

  const high = sample.flagged.filter((x) => x.flags.some((f) => f.sev === "high")).length;
  const ips = new Set(sample.flagged.map((x) => x.entry.ip)).size;
  const enabled = RULES.filter((r) => rules[r.id]).length;

  return (
    <>
      <div className={styles.sectionTools}>
        <HealthCheckToggle />
        <MaskIpsButton />
        <Button variant={showRules ? "default" : "outline"} size="sm" type="button" onClick={() => setShowRules((v) => !v)} aria-expanded={showRules}>
          <SlidersHorizontal size={13} />Rules {enabled}/{RULES.length}
        </Button>
      </div>
      {host && <div className="form-actions"><Button asChild variant="outline" size="sm"><Link to="/insights/anomalies"><X size={12} />Clear host filter</Link></Button></div>}
      <CoverageNote coverage={sample.data?.coverage} hours={hours} periodLabel={periodLabel} />
      <TrafficFreshness fetchedAt={sample.fetchedAt} latest={sample.entries[0]?.time} />

      {showRules && (
        <Panel title="Detection rules" meta="Applied to the recent request sample">
          <div className={styles.ruleGrid}>
            {RULES.map((r) => (
              <label key={r.id} className={styles.ruleItem}>
                <span className={cn(styles.sevDot, SEV_CLASS[r.sev])} />
                <span className={styles.ruleText}>
                  <span>{r.label}</span>
                  <small>{r.desc}</small>
                </span>
                <Switch checked={rules[r.id]} onCheckedChange={(v) => setRules((cur) => ({ ...cur, [r.id]: v }))} />
              </label>
            ))}
          </div>
        </Panel>
      )}

      <StatRow>
        <StatTile label="Flagged requests" value={sample.flagged.length} tone={sample.flagged.length > 0 ? "warn" : "ok"} sub={`of the latest ${Math.min(sample.entries.length, LOG_LIMIT)}`} />
        <StatTile label="High severity" value={high} tone={high > 0 ? "bad" : null} />
        <StatTile label="Source IPs" value={ips} sub="behind flagged requests" />
        <StatTile label="Rules on" value={enabled} total={RULES.length} />
      </StatRow>

      {sample.loading ? (
        <ChartState loading empty={false} emptyText="" height={160}>{null}</ChartState>
      ) : sample.error || (sample.data && !sample.data.available) ? (
        <Notice tone="bad">{sample.data?.error ?? "Couldn't load the Nginx request sample."}</Notice>
      ) : groups.length === 0 ? (
        <Panel title={sample.entries.length ? "No rule matches" : "No sampled requests"} icon={ShieldAlert}>
          <div className={styles.emptyText}>{sample.entries.length ? "The sampled requests did not match any enabled rules." : "No requests are available for this scope and period."}</div>
        </Panel>
      ) : (
        <div className={styles.groupList}>
          {groups.map(({ rule, items }) => (
            <ExpandableCard
              key={rule.id}
              defaultOpen={rule.sev === "high"}
              title={
                <span className={styles.groupTitle}>
                  <span className={cn(styles.sevDot, SEV_CLASS[rule.sev])} />
                  {rule.label}
                  <Badge variant={severityVariant(rule.sev)}>{rule.sev}</Badge>
                </span>
              }
              summary={<span className={styles.dim}>{items.length} req</span>}
            >
              {items.slice(0, 10).map(({ entry: e, flag }, index) => {
                const display = displayRequest(e, maskIps);
                return (
                  <button type="button" key={`${e.time}-${index}`} className={styles.anomalyRow} onClick={() => setSelected(e)}>
                    <span className={styles.dim}>{formatClock(e.time)}</span>
                    <span className={styles.dim}>{display.ip}</span>
                    <span className={styles.matchedRequest}>
                      <span className={styles.trunc}>{e.method} {display.host ? <span className={styles.dim}>{display.host}</span> : null}{display.path}</span>
                      <span className={styles.matchedField}>Matched field · {flag.field}{flag.field === "HTTP status" ? ` ${e.status}` : ""}</span>
                    </span>
                    <span style={{ color: statusColor(e.status) }}>{e.status}</span>
                  </button>
                );
              })}
              <div className="form-actions mt-2">
                <Button asChild variant="outline" size="sm"><Link to={trafficDetailsHref("requests", { rule: rule.id, host })}>Matching requests ({items.length})</Link></Button>
              </div>
            </ExpandableCard>
          ))}
        </div>
      )}

      {selected && <RequestDetail entry={selected} onClose={() => setSelected(null)} />}
    </>
  );
}
