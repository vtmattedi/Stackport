import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { CertbotEntry } from "../../api/types";
import { ProjectGlyph } from "../../components/ProjectGlyph";
import { formatShortDateTime } from "../../lib/format";
import { queryKeys } from "../../lib/queryKeys";
import { timeUntil, upcoming } from "../../lib/overview";
import styles from "./Overview.module.scss";

const MINUTES = 60_000;

/** Renewals, backups and updates that are on their way. */
export function ComingUp({ certificates, reclaimable }: { certificates?: CertbotEntry[]; reclaimable?: string }) {
  const update = useQuery({ queryKey: ["stackport-update-summary"], queryFn: api.getAppUpdateSummary, staleTime: 2 * MINUTES, retry: false });
  const backups = useQuery({ queryKey: ["backup", "scheduled"], queryFn: api.getScheduledBackups, staleTime: 5 * MINUTES, retry: false });
  const tokens = useQuery({ queryKey: queryKeys.apiTokens, queryFn: api.listApiTokens, staleTime: 5 * MINUTES, retry: false });
  const items = upcoming({ certificates, reclaimable, update: update.data, schedules: backups.data?.settings.schedules, tokens: tokens.data }).slice(0, 7);
  const noBackups = backups.data && !backups.data.settings.schedules.some(({ enabled }) => enabled);
  return (
    <section className={styles.card} aria-labelledby="coming-heading">
      <header><h2 id="coming-heading">Coming up</h2></header>
      {items.length === 0 && !noBackups && <p className={styles.calm}>Nothing planned.</p>}
      <ul className={styles.feed}>
        {items.map((item) => <li key={item.id} className={styles.coming}>
          <ProjectGlyph size={20} status={item.tone === "bad" ? "down" : item.tone === "warn" ? "problem" : "ready"} />
          <span><Link to={item.to}>{item.subject}</Link> {item.text}</span>
          <time dateTime={item.at ?? undefined} title={item.at ? formatShortDateTime(item.at) : undefined}>{timeUntil(item.at)}</time>
        </li>)}
        {noBackups && <li className={styles.coming}>
          <ProjectGlyph size={20} status="unknown" /><span><Link to="/server/backups">Backups</Link> are not scheduled</span><span />
        </li>}
      </ul>
    </section>
  );
}
