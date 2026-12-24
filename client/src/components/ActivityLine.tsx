import { Link } from "react-router-dom";
import type { ActivityItem } from "../api/types";
import { activityLink } from "../lib/activity";
import { formatShortDateTime } from "../lib/format";
import { ProjectGlyph } from "./ProjectGlyph";
import { TimeAgo } from "./TimeAgo";
import styles from "./ActivityLine.module.scss";

const TRIGGER: Record<string, string> = { auto: "by a new commit", webhook: "by a push", mcp: "by an AI client", backup: "for a backup", move: "for a move" };

/** Who or what caused it, when that adds something. */
export function activityCause(item: ActivityItem): string | null {
  if (item.kind === "sign-in" && item.actor === item.subject) return null;
  if (item.trigger && TRIGGER[item.trigger]) return TRIGGER[item.trigger]!;
  if (!item.actor || item.actor === "system" || item.actor === "unknown") return null;
  return `by ${item.actor.startsWith("token:") ? `the token ${item.actor.slice(6)}` : item.actor.startsWith("peer:") ? "a paired server" : item.actor}`;
}

/** One thing that happened, on one line. */
export function ActivityLine({ item, exact }: { item: ActivityItem; /** Clock time, for a list already grouped by day. */ exact?: boolean }) {
  const to = activityLink(item);
  const cause = activityCause(item);
  return (
    <div className={styles.line}>
      <ProjectGlyph size={20} status={item.ok === null ? "unknown" : item.ok ? "ready" : "down"} />
      <span className={styles.text}>
        {to ? <Link to={to}>{item.subject}</Link> : <strong>{item.subject}</strong>}{" "}
        <span data-failed={item.ok === false || undefined}>{item.text}</span>
        {cause && <span className={styles.dim}> {cause}</span>}
      </span>
      <span className={styles.when}>{exact ? <time dateTime={item.at} title={formatShortDateTime(item.at)}>{new Date(item.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</time> : <TimeAgo ts={item.at} />}</span>
    </div>
  );
}
