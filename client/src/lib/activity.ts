import { isListedDeployment } from "./actionLabels";
import type { ActivityItem } from "../api/types";

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

/** "Today", "Yesterday", then the weekday and date. */
export function dayLabel(at: string, now = new Date()): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "Unknown day";
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dayKey(date) === dayKey(now)) return "Today";
  if (dayKey(date) === dayKey(yesterday)) return "Yesterday";
  return date.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", ...(date.getFullYear() !== now.getFullYear() && { year: "numeric" }) });
}

export function groupByDay(items: readonly ActivityItem[], now = new Date()): { label: string; items: ActivityItem[] }[] {
  const groups: { label: string; items: ActivityItem[] }[] = [];
  for (const item of items) {
    const label = dayLabel(item.at, now);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.items.push(item); else groups.push({ label, items: [item] });
  }
  return groups;
}

const SERVER_PAGES: [RegExp, string][] = [
  [/^(system\.nginx-app-config|nginx-app$)/, "/domains/console"],
  [/^(system\.nginx-|nginx-)/, "/domains/proxy"],
  [/^(system\.certbot|certbot-)/, "/domains/hostnames"],
  [/^(domain|dns)\./, "/domains/base"],
  [/^docker\.network-/, "/server/network"],
  [/^(system\.docker|docker-|repo-folder\.)/, "/server/storage"],
  [/^(scheduled-backup|project-backup|full-)/, "/server/backups"],
  [/^(host\.|system\.self|self-)/, "/server/updates"],
  [/^credential\./, "/settings/credentials"],
  [/^hostinger\./, "/settings/credentials#hostinger"],
  [/^(api-token|oauth|mcp)\./, "/settings/api"],
  [/^peer\./, "/settings/servers"],
  [/^github-app\./, "/settings/git"],
  [/^(passkey|admin|encryption)/, "/settings/account"],
];

/** The page where what happened can be seen or changed. */
export function activityLink(item: Pick<ActivityItem, "instanceId" | "kind" | "action">): string | null {
  if (item.instanceId !== null) {
    const { action } = item;
    const tab = item.kind === "deploy" ? (isListedDeployment(action) ? "/deployments" : "")
      : action.includes(".env-") ? "/variables"
      : /\.(domain|tcp-exposure|ssl|certificate)|^(ssl|domain)-/.test(action) ? "/domains" : "";
    return `/instances/${item.instanceId}${tab}`;
  }
  return SERVER_PAGES.find(([pattern]) => pattern.test(item.action))?.[1] ?? null;
}
