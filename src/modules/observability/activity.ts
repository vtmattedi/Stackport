import { getDatabase } from "../../config/database";
import { getAuditEntries, type AuditEntry } from "../../shared/auditStore";
import { DEPLOY_ACTION_KINDS } from "../actions/registry";
import { listInstances } from "../projects/instances";
import { activityText } from "./activityText";

/** One timeline of what happened on this server: runs (from the actions table, with their result) and audited changes and sign-ins. */

export const ACTIVITY_KINDS = ["deploy", "change", "sign-in"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export interface ActivityItem {
  id: string;
  at: string;
  kind: ActivityKind;
  /** The project, hostname, person or part of the server it is about. */
  subject: string;
  /** Reads after the subject: "variables changed". */
  text: string;
  /** null while it runs. */
  ok: boolean | null;
  actor: string | null;
  /** What started a run: manual, auto, webhook, mcp, backup, move. */
  trigger: string | null;
  /** The instance it is about, when it still exists. */
  instanceId: number | null;
  /** The recorded names, for the details. */
  action: string;
  target: string | null;
  /** The run whose log can be read. */
  runId: string | null;
  durationS: number | null;
  commit: { sha: string | null; message: string | null; branch: string | null } | null;
  meta: Record<string, unknown> | null;
}

export interface ActivityQuery {
  kind?: ActivityKind;
  q?: string;
  instanceIds?: ReadonlySet<number>;
  /** Only what is older than this, for the next page. */
  before?: string;
  limit?: number;
  /** Reads, connections and previews, which change nothing. Left out unless asked for. */
  includeReads?: boolean;
}

export interface ActivityPage { items: ActivityItem[]; next: string | null }

interface RunRow {
  id: string; key: string; kind: string; instance_id: number | null; status: string; triggered_by: string;
  commit_sha: string | null; commit_message: string | null; branch: string | null;
  started_at: string; finished_at: string | null; log_path: string | null;
}

const RUN_LIMIT = 2_000;
const MATCH_MS = 30_000;
/** Runs of a project that belong with its deploys: they replace or stop what is running. */
const DEPLOY_LIKE = new Set<string>([...DEPLOY_ACTION_KINDS, "restart", "stop", "stop-purge", "redeploy-service", "build"]);
const SIGN_IN = /^(login|logout|setup\.|passkey\.|admin\.|oauth\.|api-token\.)/;
const READS = new Set([
  "mcp.tool", "mcp.write.preview", "status-stream.connect", "status-stream.disconnect", "system.logs-stream-open", "system.logs-stream-close",
  "system.container-logs", "system.shell-close", "project.favorite", "project.unfavorite", "project.health-check", "webhook.dry-run",
]);
/** Audited once per finished run; the run itself is on the timeline, so these only tell who started it. */
const RUN_AUDIT = new Map(Object.entries({
  "project.deploy": "deploy", "project.compose": "compose", "project.build": "build", "project.recreate": "recreate", "project.restart": "restart",
  "project.force-rebuild": "force-rebuild", "project.rollback": "rollback", "project.pull": "pull", "project.upload": "upload", "project.stop": "stop",
  "project.stop-purge": "stop-purge", "project.redeploy-service": "redeploy-service", "project.drop-volumes": "drop-volumes", "project.ssl-issue": "ssl-issue",
  "system.nginx-apply": "nginx-apply", "system.nginx-app-config": "nginx-app", "system.docker-prune": "docker-prune",
  "system.certbot-issue": "certbot-issue", "system.certbot-renew": "certbot-renew", "system.certbot-delete": "certbot-delete",
}));

/** What a server-wide action is about when its recorded target says nothing to a person. */
function serverSubject(action: string, target: string): string {
  if (action.startsWith("github-app.")) return "GitHub";
  if (/^(system\.nginx|nginx-|system\.docker|docker-|host\.|system\.hardening|system\.certbot-email|system\.certbot-auto|status-stream\.|scheduled-backup\.|project-backup\.|full-|system\.self|hostinger\.|encryption-task|dns\.zone|peer\.|domain\.remove)/.test(action)) return "Server";
  return target && target !== "-" && target !== "app_meta" ? target : "Server";
}

export function listActivity(query: ActivityQuery = {}): ActivityPage {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const instances = listInstances();
  const byId = new Map(instances.map((instance) => [instance.id, instance]));
  const primaryOf = new Map(instances.filter((instance) => instance.isPrimary).map((instance) => [instance.projectId, instance.id]));
  const byName = new Map(instances.map((instance) => [instance.name, instance.id]));
  const before = query.before ? Date.parse(query.before) : Number.POSITIVE_INFINITY;

  const rows = getDatabase().prepare(
    `SELECT id, key, kind, instance_id, status, triggered_by, commit_sha, commit_message, branch, started_at, finished_at, log_path
     FROM actions ${query.before ? "WHERE started_at < ?" : ""} ORDER BY started_at DESC LIMIT ${RUN_LIMIT}`,
  ).all(...(query.before ? [query.before] : [])) as RunRow[];

  const finishedRuns = new Map<string, { item: ActivityItem; finished: number }[]>();
  const items: ActivityItem[] = rows.map((row) => {
    const ok = row.status === "running" ? null : row.status === "success";
    const named = row.instance_id === null ? undefined : byId.get(row.instance_id)?.name;
    const domain = /^system:certbot:(.+)$/.exec(row.key)?.[1];
    const item: ActivityItem = {
      id: `run:${row.id}`, at: row.started_at, kind: DEPLOY_LIKE.has(row.kind) ? "deploy" : "change",
      subject: named ?? domain ?? (row.instance_id === null ? "Server" : "A removed project"),
      text: row.status === "cancelled" ? `${activityText(row.kind, false).replace(/ (failed|could not be .*)$/, "")} canceled` : activityText(row.kind, ok),
      ok, actor: null, trigger: row.triggered_by, instanceId: named ? row.instance_id : null, action: row.kind, target: null,
      runId: row.log_path ? row.id : null,
      durationS: row.finished_at ? Math.max(0, Math.round((Date.parse(row.finished_at) - Date.parse(row.started_at)) / 1000)) : null,
      commit: row.commit_sha || row.commit_message || row.branch ? { sha: row.commit_sha, message: row.commit_message, branch: row.branch } : null,
      meta: null,
    };
    if (row.finished_at) {
      const key = `${row.instance_id ?? "-"}:${row.kind}`;
      finishedRuns.set(key, [...(finishedRuns.get(key) ?? []), { item, finished: Date.parse(row.finished_at) }]);
    }
    return item;
  });

  getAuditEntries(1_000).forEach((entry, index) => {
    const instanceId = auditInstance(entry, byId, byName, primaryOf);
    const runKind = RUN_AUDIT.get(entry.action);
    if (runKind) {
      // An audit line is written when the run ends, a moment before the run itself is closed.
      const run = finishedRuns.get(`${instanceId ?? "-"}:${runKind}`)?.find(({ finished }) => Math.abs(finished - Date.parse(entry.ts)) < MATCH_MS);
      if (run) { run.item.actor = entry.actor; return; }
    }
    if (Date.parse(entry.ts) >= before) return;
    if (!query.includeReads && READS.has(entry.action) && entry.result === "ok") return;
    const signIn = SIGN_IN.test(entry.action);
    const named = instanceId === null ? undefined : byId.get(instanceId)?.name;
    items.push({
      id: `audit:${entry.ts}:${index}`, at: entry.ts, kind: signIn ? "sign-in" : runKind && DEPLOY_LIKE.has(runKind) ? "deploy" : "change",
      subject: named ?? (signIn ? /^(oauth\.(approve|deny)|api-token\.)/.test(entry.action) ? entry.target : entry.actor : serverSubject(entry.action, entry.target)),
      text: activityText(runKind ?? entry.action, entry.result === "ok"),
      ok: entry.result === "ok", actor: entry.actor, trigger: null, instanceId: named ? instanceId : null, action: entry.action,
      target: entry.target === "-" ? null : entry.target, runId: null, durationS: null, commit: null, meta: entry.meta ?? null,
    });
  });

  const terms = (query.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const matching = items.filter((item) => {
    if (query.kind && item.kind !== query.kind) return false;
    if (query.instanceIds?.size && (item.instanceId === null || !query.instanceIds.has(item.instanceId))) return false;
    if (!terms.length) return true;
    const text = [item.subject, item.text, item.actor, item.action, item.target, item.trigger, item.commit?.message, item.commit?.branch, item.commit?.sha].filter(Boolean).join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  }).sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  const page = matching.slice(0, limit);
  return { items: page, next: matching.length > limit ? page[page.length - 1]!.at : null };
}

/** The instance an audit line is about: by recorded id, by the id in its target, or by name. */
function auditInstance(entry: AuditEntry, byId: ReadonlyMap<number, unknown>, byName: ReadonlyMap<string, number>, primaryOf: ReadonlyMap<number, number>): number | null {
  const known = (id: unknown): number | null => typeof id === "number" && byId.has(id) ? id : null;
  const recorded = known(entry.meta?.["instanceId"]);
  if (recorded !== null) return recorded;
  if (!/^(project|instance|project-backup|repo-folder|scheduled-backup\.project|move|transfer)/.test(entry.action) || entry.action === "instance.rename") return null;
  if (BY_PROJECT_ID.test(entry.action)) {
    const projectId = typeof entry.meta?.["projectId"] === "number" ? entry.meta["projectId"] : Number(entry.target);
    return primaryOf.get(projectId) ?? null;
  }
  const inMeta = known(entry.meta?.["projectId"]);
  if (inMeta !== null) return inMeta;
  const prefix = entry.target.split(":")[0] ?? "";
  if (/^\d+$/.test(prefix)) return known(Number(prefix));
  return byName.get(entry.target) ?? byName.get(prefix) ?? null;
}

/** These name the project; the others that say "projectId" name an instance. */
const BY_PROJECT_ID = /^project\.(create|update|delete|favorite|unfavorite|github-auth|compose-policy-enforcement|hardening)$/;
